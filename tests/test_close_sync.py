import base64
import copy
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request
from uuid import uuid4
import zipfile

spec = importlib.util.spec_from_file_location("close_sync", Path(__file__).resolve().parents[1] / "sync/worker.py")
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
CSV = b"\xef\xbb\xbfid,lead_name,display_name,primary_contact_name,primary_contact_first_name,primary_contact_primary_email,custom.Industry,date_created\nlead_A,Northstar,,Alex Morgan,Alex,alex@example.com,Technology,2026-11-01T10:00:00Z\nlead_B,,Summit,Jordan Lee,Jordan,jordan@example.com,Finance,2026-11-02T10:00:00Z\n"


class FakeDB:
    def __init__(self):
        self.job = {"id": str(uuid4()), "lease_token": str(uuid4()), "status": "queued", "phase": "exporting", "export_id": None,
                    "synced_at": "2026-11-16T10:00:00+00:00", "total_rows": None, "rows_processed": 0, "csv_sha256": None}
        self.calls = []; self.rows = {}; self.batches = []
        self.lose_batch = None

    def completed(self, ids):
        return {self.job["id"]} & set(ids) if self.job["status"] == "completed" else set()

    def rpc(self, name, data):
        self.calls.append((name, copy.deepcopy(data)))
        j = self.job
        if name == "claim_close_lead_sync":
            if j["status"] not in ("queued", "retrying"):
                return None
            j["status"] = j["phase"]; j["lease_token"] = str(uuid4())
            return copy.deepcopy(j)
        if data["p_token"] != j["lease_token"] or j["status"] not in ("exporting", "downloading", "importing"):
            raise sync.LeaseLost()
        if name == "update_close_lead_sync":
            op, value = data["p_operation"], data["p_data"]
            if op == "export": j["export_id"] = value["export_id"]
            if op == "download": j["status"] = j["phase"] = "downloading"
            if op == "prepared":
                if j["csv_sha256"] and j["csv_sha256"] != value["csv_sha256"]:
                    raise sync.SyncFailure("Export changed")
                j.update(value); j["status"] = j["phase"] = "importing"
            if op == "complete":
                assert j["rows_processed"] == j["total_rows"]
                j["status"] = "completed"
            if op == "failure":
                j["status"] = "retrying" if value.get("retryable") else "failed"
                j["error"] = value["error"]
            return copy.deepcopy(j)
        if name == "import_close_lead_batch":
            assert data["p_offset"] == j["rows_processed"]
            loss = self.lose_batch; self.lose_batch = None
            if loss == "before":
                raise sync.SyncFailure("Response lost", True)
            for row in data["p_rows"]: self.rows[row["close_lead_id"]] = copy.deepcopy(row)
            self.batches.append(copy.deepcopy(data)); j["rows_processed"] += len(data["p_rows"])
            if loss == "after":
                raise sync.SyncFailure("Response lost", True)
            return copy.deepcopy(j)
        raise AssertionError(name)


class FakeClose:
    def __init__(self, content=CSV):
        self.content = content; self.creates = 0; self.downloads = 0; self.fail_download = False
    def create_export(self):
        self.creates += 1; return "expo_Test"
    def export(self, export_id):
        assert export_id == "expo_Test"
        return {"status": "done", "download_url": "https://api.close.com/download"}
    def download(self, url, destination, heartbeat, suffix):
        self.downloads += 1
        if self.fail_download:
            self.fail_download = False
            raise sync.SyncFailure("Download interrupted", True)
        destination.write_bytes(self.content)


class Response(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *_): self.close()


class CloseSyncTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.cache = Path(self.temp.name)
        self.db, self.close = FakeDB(), FakeClose()
        self.worker = sync.Worker(self.db, self.close, self.cache)
    def tearDown(self): self.temp.cleanup()

    def test_exact_primary_contact_mapping_keeps_raw_source_strings(self):
        record = sync.map_lead({"id": "lead_A", "lead_name": " ", "display_name": " Company ", "primary_contact_name": " Alex ", "primary_contact_first_name": " Alex ", "primary_contact_last_name": " Morgan ", "primary_contact_title": " Director ", "primary_contact_primary_email": " alex@example.com ", "url": " https://example.com ", "status_label": " Customer ", "custom.Industry": " Technology ", "missing": None}, "timestamp")
        self.assertEqual(record["company_name"], "Company")
        self.assertEqual(record["email"], "alex@example.com")
        self.assertEqual(record["contact_title"], "Director")
        self.assertEqual(record["last_name"], "Morgan")
        self.assertEqual(record["source_data"]["display_name"], " Company ")
        self.assertEqual(record["source_data"]["missing"], "")
        self.assertEqual(record["last_synced_at"], "timestamp")

    def test_full_sync_uses_bom_csv_mapping_and_completes(self):
        self.assertTrue(self.worker.run_once())
        self.assertEqual(self.db.job["status"], "completed")
        self.assertEqual(self.db.job["rows_processed"], 2)
        self.assertEqual(self.db.rows["lead_B"]["company_name"], "Summit")
        self.assertEqual(self.db.rows["lead_A"]["source_data"]["date_created"], "2026-11-01T10:00:00Z")
        self.assertEqual(self.close.creates, 1)
        self.assertFalse(list(self.cache.iterdir()))

    def test_entire_export_is_validated_before_any_import(self):
        for content in [b"id,email\n", b"email\na@example.com\n", b"id,email\nlead_A,a@example.com\nlead_A,b@example.com\n", b"id,email\nlead_A,a@example.com\n,b@example.com\n", b"id,id\nlead_A,lead_A\n", b'id,email\nlead_A,"unterminated\n']:
            with self.subTest(content=content):
                db, close = FakeDB(), FakeClose(content)
                sync.Worker(db, close, self.cache).run_once()
                self.assertEqual(db.job["status"], "failed")
                self.assertEqual(db.rows, {})
                self.assertEqual(db.batches, [])

    def test_lost_committed_batch_response_resumes_without_double_counting(self):
        self.db.lose_batch = "after"
        self.worker.run_once()
        self.assertEqual(self.db.job["status"], "retrying")
        self.assertEqual(self.db.job["rows_processed"], 2)
        sync.Worker(self.db, self.close, self.cache).run_once()
        self.assertEqual(self.db.job["status"], "completed")
        self.assertEqual(len(self.db.batches), 1)
        self.assertEqual(self.close.creates, 1)
        self.assertEqual(self.close.downloads, 1)

    def test_lost_uncommitted_batch_response_retries_original_offset(self):
        self.db.lose_batch = "before"
        self.worker.run_once()
        self.assertEqual(self.db.job["rows_processed"], 0)
        self.worker.run_once()
        self.assertEqual(self.db.job["status"], "completed")
        self.assertEqual(self.db.batches[0]["p_offset"], 0)
        self.assertEqual(self.close.creates, 1)

    def test_completed_cache_cleanup_handles_lost_completion_response(self):
        original = self.db.rpc
        def rpc(name, data):
            result = original(name, data)
            if data.get("p_operation") == "complete":
                raise sync.SyncFailure("Completion response lost", True)
            return result
        with patch.object(self.db, "rpc", side_effect=rpc):
            self.worker.run_once()
        self.assertEqual(self.db.job["status"], "completed")
        self.assertTrue(list(self.cache.iterdir()))
        other = self.cache / (str(uuid4()) + ".csv"); other.write_bytes(b"failed job cache")
        unrelated = self.cache / "notes.txt"; unrelated.write_text("not an application cache")
        named_note = self.cache / (self.db.job["id"] + ".txt"); named_note.write_text("keep")
        self.worker.cleanup_completed()
        self.assertTrue(other.exists()); self.assertTrue(unrelated.exists()); self.assertTrue(named_note.exists())
        self.assertFalse((self.cache / (self.db.job["id"] + ".csv")).exists())

    def test_download_failure_resumes_same_export(self):
        self.close.fail_download = True
        self.worker.run_once()
        self.assertEqual(self.db.job["status"], "retrying")
        self.assertEqual(self.db.job["export_id"], "expo_Test")
        self.worker.run_once()
        self.assertEqual(self.close.creates, 1)
        self.assertEqual(self.close.downloads, 2)
        self.assertEqual(self.db.job["status"], "completed")

    def test_corrupted_cache_is_redownloaded_without_mixing_exports(self):
        self.db.lose_batch = "before"
        self.worker.run_once()
        (self.cache / (self.db.job["id"] + ".csv")).write_bytes(b"corrupt")
        self.worker.run_once()
        self.assertEqual(self.close.downloads, 2)
        self.assertEqual(self.db.job["status"], "completed")

    def test_changed_export_hash_blocks_resume_before_any_new_batch(self):
        self.db.lose_batch = "after"; self.worker.batch_size = 1
        self.worker.run_once()
        self.assertEqual(self.db.job["rows_processed"], 1)
        (self.cache / (self.db.job["id"] + ".csv")).unlink()
        self.close.content = CSV.replace(b"Northstar", b"New Name")
        self.worker.run_once()
        self.assertEqual(self.db.job["status"], "failed")
        self.assertEqual(len(self.db.batches), 1)
        self.assertNotIn("lead_B", self.db.rows)

    def test_stale_worker_is_fenced_before_requesting_a_new_export(self):
        old = self.db.rpc("claim_close_lead_sync", {})
        self.db.job["lease_token"] = str(uuid4())
        with self.assertRaises(sync.LeaseLost): self.worker.process(old)
        self.assertEqual(self.close.creates, 0)
        self.assertEqual(self.db.rows, {})

    def test_stopping_preserves_checkpoint_for_restart(self):
        worker = sync.Worker(self.db, self.close, self.cache, stopping=lambda: True)
        worker.run_once()
        self.assertEqual(self.close.creates, 0)
        self.assertNotEqual(self.db.job["status"], "failed")

    def test_close_export_request_matches_supplied_flow_without_filter_or_done_email(self):
        close = sync.Close("secret")
        with patch.object(close.opener, "open", return_value=Response(b'{"id":"expo_Test"}')) as opened:
            self.assertEqual(close.create_export(), "expo_Test")
        request = opened.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.close.com/api/v1/export/lead/")
        self.assertEqual(request.get_header("Authorization"), "Basic " + base64.b64encode(b"secret:").decode())
        self.assertEqual(json.loads(request.data), {"format": "json", "type": "leads", "send_done_email": False})

    def test_json_export_expands_all_contacts_and_emails_and_supports_zip_and_ndjson(self):
        leads = [
            {
                "id": "lead_Multi",
                "name": "Acme Corp",
                "url": "https://acme.example",
                "status_label": "Qualified",
                "date_created": "2026-11-05T12:00:00+00:00",
                "custom": {"Industry": "SaaS"},
                "contacts": [
                    {
                        "id": "cont_1",
                        "name": "Ada Lovelace",
                        "title": "CTO",
                        "emails": [
                            {"email": "ada@acme.example", "type": "office"},
                            {"email": "ADA@acme.example", "type": "office"},
                            {"email": "ada.personal@example.org", "type": "other"},
                        ],
                    },
                    {
                        "id": "cont_2",
                        "name": "Bob Smith",
                        "title": "VP Sales",
                        "emails": [{"email": "bob@acme.example", "type": "direct"}],
                    },
                    {
                        "id": "cont_3",
                        "name": "No Email Person",
                        "title": "Advisor",
                        "emails": [],
                    },
                ],
            },
            {
                "id": "lead_Empty",
                "display_name": "Quiet Co",
                "date_created": "2026-11-06T08:00:00Z",
                "contacts": [],
            },
        ]
        # Test JSON array format
        db, close = FakeDB(), FakeClose(json.dumps(leads).encode("utf-8"))
        self.assertTrue(sync.Worker(db, close, self.cache).run_once())
        self.assertEqual(db.job["status"], "completed")
        self.assertEqual(db.job["rows_processed"], 2)
        multi = db.rows["lead_Multi"]
        self.assertEqual(multi["company_name"], "Acme Corp")
        self.assertEqual(multi["industry"], "SaaS")
        self.assertEqual(multi["contact_name"], "Ada Lovelace")
        self.assertEqual(multi["first_name"], "Ada")
        self.assertEqual(multi["email"], "ada@acme.example")
        self.assertEqual(
            [(c["close_contact_id"], c["email"], c["email_type"], c["is_primary_contact"]) for c in multi["contacts"]],
            [
                ("cont_1", "ada@acme.example", "office", True),
                ("cont_1", "ada.personal@example.org", "other", True),
                ("cont_2", "bob@acme.example", "direct", False),
                ("cont_3", "", "", False),
            ],
        )
        self.assertEqual(db.rows["lead_Empty"]["contacts"], [])

        # Test expanded lead metadata, opportunities, addresses, phones, LinkedIn, and unsubscribed extraction
        rich = sync.map_lead_json(
            {
                "id": "lead_Rich",
                "name": "Acme AI",
                "url": "https://acme.example",
                "html_url": "https://app.close.com/lead/lead_Rich/",
                "description": "Enterprise prospect",
                "status_label": "HOT",
                "created_by_name": "Prinkan Pal",
                "updated_by_name": "Meghana N",
                "custom": {
                    "Industry": "SaaS",
                    "Referral Source": "Stotio",
                    "Job_Function": "Information Technology",
                    "Seniority_Level": "CXO",
                },
                "addresses": [{"country": "US", "city": "Austin", "state": "TX"}],
                "opportunities": [
                    {"status_type": "lost", "status_label": "Lost", "user_name": "Meghana N", "date_updated": "2026-02-01T00:00:00Z"},
                    {"status_type": "active", "status_label": "First Discussion (10%)", "user_name": "Prinkan Pal", "date_updated": "2026-02-02T00:00:00Z"},
                    {"status_type": "active", "status_label": "Proposal Sent (70%)", "user_name": "Meghana N", "date_updated": "2026-02-05T00:00:00Z"},
                ],
                "contacts": [
                    {
                        "id": "cont_1",
                        "name": "Ada Lovelace",
                        "title": "CTO",
                        "date_created": "2026-02-01T10:00:00Z",
                        "date_updated": "2026-02-04T10:00:00Z",
                        "emails": [
                            {"email": "ada@acme.example", "type": "office", "is_unsubscribed": False},
                            {"email": "ADA@acme.example", "type": "office", "is_unsubscribed": True},
                        ],
                        "phones": [{"phone": "+15125550100", "phone_formatted": "+1 512-555-0100", "type": "office", "country": "US"}],
                        "urls": [{"url": "https://www.linkedin.com/in/adalovelace", "type": "url"}],
                    }
                ],
            },
            "2026-11-20T10:00:00Z",
        )
        self.assertEqual(rich["created_by_name"], "Prinkan Pal")
        self.assertEqual(rich["html_url"], "https://app.close.com/lead/lead_Rich/")
        self.assertEqual(rich["referral_source"], "Stotio")
        self.assertEqual(rich["job_function"], "Information Technology")
        self.assertEqual(rich["seniority_level"], "CXO")
        self.assertEqual((rich["country"], rich["city"], rich["state"]), ("US", "Austin", "TX"))
        self.assertTrue(rich["has_opportunity"])
        self.assertEqual(rich["opportunity_count"], 3)
        self.assertEqual(rich["active_opportunity_stage"], "Proposal Sent (70%)")
        self.assertEqual(rich["opportunity_stages"], ["First Discussion (10%)", "Lost", "Proposal Sent (70%)"])
        self.assertEqual(rich["opportunity_status_types"], ["active", "lost"])
        self.assertEqual(rich["owners"], ["Meghana N", "Prinkan Pal"])
        c1 = rich["contacts"][0]
        self.assertTrue(c1["is_unsubscribed"])
        self.assertTrue(c1["has_phone"])
        self.assertEqual(c1["primary_phone"], "+1 512-555-0100")
        self.assertEqual(c1["linkedin_url"], "https://www.linkedin.com/in/adalovelace")
        self.assertEqual(c1["contact_created_at"], "2026-02-01T10:00:00Z")

        # Test clean _split_name normalization for Last-comma-First, honorifics, email-as-name, and dotted usernames
        self.assertEqual(sync._split_name("K, Preetham", "K,", "Preetham"), ("K, Preetham", "Preetham", "K"))
        self.assertEqual(sync._split_name("Haque, Syed", "Haque,", "Syed"), ("Haque, Syed", "Syed", "Haque"))
        self.assertEqual(sync._split_name("Kapasi, Jay N.", "Kapasi,", "N."), ("Kapasi, Jay N.", "Jay", "Kapasi"))
        self.assertEqual(sync._split_name("Capt. Manoj Kumar Kalamegam", "Capt.", "Kalamegam"), ("Capt. Manoj Kumar Kalamegam", "Manoj", "Kalamegam"))
        self.assertEqual(sync._split_name("K.S. Anish Pillai", "K.S.", "Pillai"), ("K.S. Anish Pillai", "Anish", "Pillai"))
        self.assertEqual(sync._split_name("manoj.kumar .", "manoj.kumar", "."), ("manoj.kumar .", "Manoj", "Kumar"))
        self.assertEqual(sync._split_name("harish.sreedasyam@accenture.com", "harish.sreedasyam@accenture.com", ""), ("harish.sreedasyam@accenture.com", "", ""))

        # Test NDJSON format
        ndjson = "\n".join(json.dumps(item) for item in leads).encode("utf-8")
        db2, close2 = FakeDB(), FakeClose(ndjson)
        self.assertTrue(sync.Worker(db2, close2, self.cache).run_once())
        self.assertEqual(db2.job["status"], "completed")
        self.assertEqual(len(db2.rows["lead_Multi"]["contacts"]), 4)

        # Test zip archive decompression in Close.download
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("leads.json", json.dumps(leads).encode("utf-8"))
        close_client = sync.Close("secret")
        with patch.object(close_client.download_opener, "open", return_value=Response(buf.getvalue())):
            dest = self.cache / "export.json"
            close_client.download("https://api.close.com/download.zip", dest, lambda **_: None, "zip")
            self.assertEqual(json.loads(dest.read_text("utf-8"))[0]["id"], "lead_Multi")

    def test_download_scopes_close_auth_and_decodes_gzip(self):
        close = sync.Close("secret")
        for url, authenticated in [("https://api.close.com/download", True), ("https://storage.example/export.csv", False)]:
            with self.subTest(url=url), patch.object(close.download_opener, "open", return_value=Response(gzip.compress(CSV))) as opened:
                destination = self.cache / "export.csv"
                close.download(url, destination, lambda **_: None, "test")
                self.assertEqual(destination.read_bytes(), CSV)
                request = opened.call_args.args[0]
                self.assertEqual("Authorization" in request.unredirected_hdrs, authenticated)
                self.assertNotIn("Authorization", request.headers)
                self.assertEqual(request.get_header("Accept-encoding"), "identity")
        redirected = sync.DownloadRedirects().redirect_request(Request("https://api.close.com/download", headers={"Authorization": "Basic secret"}), None, 302, "Found", {}, "https://storage.example/file")
        self.assertIsNone(redirected.get_header("Authorization"))
        with self.assertRaises(sync.SyncFailure):
            sync.DownloadRedirects().redirect_request(Request("https://api.close.com/download"), None, 302, "Found", {}, "http://storage.example/file")

    def test_rate_limit_retry_delay_and_errors_do_not_expose_credentials(self):
        close = sync.Close("secret-do-not-print")
        for code in [401, 403, 429, 500]:
            error = HTTPError("https://api.close.com/", code, "Secret body", {"Retry-After": "90"}, io.BytesIO(b"secret"))
            with self.subTest(code=code), patch.object(close.opener, "open", side_effect=error), self.assertRaises(sync.SyncFailure) as raised:
                close.create_export()
            self.assertNotIn("secret", str(raised.exception).lower())
            self.assertEqual(raised.exception.retryable, code in (429,500))
            if code == 429: self.assertEqual(raised.exception.delay, 90)

    def test_database_lost_response_and_lease_error_are_distinguished(self):
        db = sync.Database("https://project.supabase.co", "sb_secret_test")
        with patch.object(db.opener, "open", side_effect=TimeoutError()), self.assertRaises(sync.SyncFailure) as raised:
            db.rpc("import_close_lead_batch", {})
        self.assertTrue(raised.exception.retryable)
        error = HTTPError("https://project.supabase.co", 400, "Bad", {}, io.BytesIO(b'{"message":"Sync lease lost"}'))
        with patch.object(db.opener, "open", side_effect=error), self.assertRaises(sync.LeaseLost):
            db.rpc("import_close_lead_batch", {})
        self.assertNotIn("Authorization", db.headers)


if __name__ == "__main__": unittest.main()
