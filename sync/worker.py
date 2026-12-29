"""Manual Close export/import jobs. Runs separately from the email worker."""
import base64
import csv
import gzip
import hashlib
import io
import itertools
import json
import logging
import os
from pathlib import Path
import re
import signal
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID
import zipfile

LOG = logging.getLogger("close_sync")
CLOSE_HOSTS = {"api.close.com", "app.close.com", "api.close.io", "app.close.io"}
MAX_EXPORT_BYTES = 256 * 1024 * 1024


class SyncFailure(RuntimeError):
    def __init__(self, message, retryable=False, delay=30):
        self.retryable = retryable
        self.delay = max(5, min(300, delay))
        super().__init__(message)


class LeaseLost(RuntimeError):
    pass


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_https(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443) or parsed.fragment:
        raise SyncFailure("Unexpected export URL.")
    return parsed


class DownloadRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_https(newurl)
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected:
            redirected.remove_header("Authorization")
        return redirected


class Database:
    def __init__(self, origin, key):
        parsed = validate_https(origin)
        if parsed.path not in ("", "/") or parsed.query:
            raise ValueError("SUPABASE_URL must be an HTTPS origin")
        if not key:
            raise ValueError("SUPABASE_SECRET_KEY is required")
        self.url = origin.rstrip("/") + "/rest/v1/"
        self.headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
        if not key.startswith("sb_secret_"):
            self.headers["Authorization"] = "Bearer " + key
        self.opener = build_opener(NoRedirects())

    def rpc(self, name, data):
        request = Request(self.url + "rpc/" + name, data=json.dumps(data, ensure_ascii=False, allow_nan=False).encode(), headers=self.headers, method="POST")
        try:
            with self.opener.open(request, timeout=120) as response:
                return json.load(response)
        except HTTPError as exc:
            if exc.code == 400:
                try:
                    message = json.load(exc).get("message", "")
                except (ValueError, OSError):
                    message = ""
                if "Sync lease lost" in message:
                    raise LeaseLost() from None
                if "Export changed" in message:
                    raise SyncFailure("Export contents changed. Start a fresh sync instead of resuming.") from None
                raise SyncFailure("Database rejected the import checkpoint. Check migration 010 and source data.") from None
            raise SyncFailure(f"Database request failed (HTTP {exc.code}).", exc.code in (408,429) or exc.code >= 500) from None
        except (URLError, OSError, ValueError):
            raise SyncFailure("Database response lost. The batch may have committed; progress will be rechecked.", True) from None

    def completed(self, ids):
        params = urlencode({"select": "id", "status": "eq.completed", "id": "in.(" + ",".join(ids) + ")"})
        try:
            with self.opener.open(Request(self.url + "close_lead_sync_jobs?" + params, headers=self.headers), timeout=60) as response:
                rows = json.load(response)
            return {row["id"] for row in rows}
        except (HTTPError, URLError, OSError, ValueError, KeyError):
            raise SyncFailure("Could not check completed sync cache entries.", True) from None


class Close:
    def __init__(self, key):
        if not key or not key.strip():
            raise ValueError("CLOSE_API_KEY is required")
        self.authorization = "Basic " + base64.b64encode((key.strip() + ":").encode()).decode("ascii")
        self.opener = build_opener(NoRedirects())
        self.download_opener = build_opener(DownloadRedirects())

    def request(self, path, body=None):
        headers = {"Authorization": self.authorization, "Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body).encode(); headers["Content-Type"] = "application/json"
        try:
            request = Request("https://api.close.com/api/v1/" + path, data=data, headers=headers, method="POST" if body is not None else "GET")
            with self.opener.open(request, timeout=60) as response:
                result = json.load(response)
            if not isinstance(result, dict):
                raise SyncFailure("Close returned an invalid response.", True)
            return result
        except HTTPError as exc:
            if exc.code in (401,403):
                raise SyncFailure("Close authentication failed. Check the sync worker API key and export permissions.") from None
            try:
                delay = int(exc.headers.get("Retry-After", "30"))
            except (ValueError, AttributeError):
                delay = 30
            raise SyncFailure(f"Close request failed (HTTP {exc.code}).", exc.code in (408,429) or exc.code >= 500, delay) from None
        except (URLError, OSError, ValueError):
            raise SyncFailure("Could not reach Close or parse its response.", True) from None

    def create_export(self):
        result = self.request("export/lead/", {"format": "json", "type": "leads", "send_done_email": False})
        export_id = result.get("id", "")
        if not isinstance(export_id, str) or not re.fullmatch(r"expo_[A-Za-z0-9]+", export_id):
            raise SyncFailure("Close did not return a valid export ID.", True)
        return export_id

    def export(self, export_id):
        if not re.fullmatch(r"expo_[A-Za-z0-9]+", export_id):
            raise SyncFailure("Invalid saved Close export ID.")
        return self.request("export/lead/" + quote(export_id, safe="") + "/")

    def download(self, url, destination, heartbeat, suffix):
        parsed = validate_https(url)
        request = Request(url, headers={"Accept-Encoding": "identity"})
        if parsed.hostname in CLOSE_HOSTS:
            # Never forward this credential to a redirect destination.
            request.add_unredirected_header("Authorization", self.authorization)
        raw = destination.with_name(destination.name + "." + suffix + ".download")
        decoded = destination.with_name(destination.name + "." + suffix + ".decoded")
        try:
            with self.download_opener.open(request, timeout=120) as response, raw.open("wb") as output:
                count = 0
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    count += len(chunk)
                    if count > MAX_EXPORT_BYTES:
                        raise SyncFailure("Close export exceeds the 256 MiB import limit.")
                    output.write(chunk); heartbeat()
                output.flush(); os.fsync(output.fileno())
            with raw.open("rb") as source:
                magic = source.read(4); source.seek(0)
                if magic[:2] == b"\x1f\x8b":
                    with gzip.GzipFile(fileobj=source) as reader, decoded.open("wb") as output:
                        _copy_bounded(reader, output, heartbeat)
                elif magic[:4] in (b"PK\x03\x04", b"PK\x05\x06"):
                    with zipfile.ZipFile(source) as archive:
                        members = [info for info in archive.infolist() if not info.is_dir()]
                        if len(members) != 1:
                            raise SyncFailure("Close returned an unexpected zip export structure.")
                        with archive.open(members[0], "r") as reader, decoded.open("wb") as output:
                            _copy_bounded(reader, output, heartbeat)
                else:
                    with decoded.open("wb") as output:
                        _copy_bounded(source, output, heartbeat)
            heartbeat(force=True)
            decoded.replace(destination)
        except HTTPError as exc:
            raise SyncFailure(f"Export download failed (HTTP {exc.code}).", exc.code in (408,429) or exc.code >= 500) from None
        except (gzip.BadGzipFile, zipfile.BadZipFile, EOFError):
            raise SyncFailure("Close returned an invalid compressed export.") from None
        except (URLError, TimeoutError):
            raise SyncFailure("Export download interrupted. The original export will be retried.", True) from None
        finally:
            raw.unlink(missing_ok=True); decoded.unlink(missing_ok=True)


def _copy_bounded(reader, output, heartbeat):
    count = 0
    while True:
        chunk = reader.read(1024 * 1024)
        if not chunk:
            break
        count += len(chunk)
        if count > MAX_EXPORT_BYTES:
            raise SyncFailure("Decoded Close export exceeds the 256 MiB import limit.")
        output.write(chunk); heartbeat()
    output.flush(); os.fsync(output.fileno())


def _clean(value):
    return str(value).strip() if value is not None else ""


_HONORIFICS = {
    "mr", "mrs", "ms", "miss", "mx", "dr", "prof", "professor", "sir", "madam",
    "capt", "captain", "col", "colonel", "maj", "major", "gen", "general",
    "lt", "rev", "hon", "shri", "smt", "eng", "engr",
}
_NAME_SUFFIXES = {
    "jr", "sr", "ii", "iii", "iv", "v", "phd", "md", "mba", "cpa", "pmp",
    "esq", "cfa", "cissp", "inc", "llc", "ltd", "gmbh", "corp", "pvt", "llp",
}
_NON_PERSON_COMMA_PREFIXES = {
    "office", "events", "event", "team", "department", "dept", "support",
    "admin", "info", "sales", "hr", "marketing", "operations", "ops",
    "helpdesk", "careers", "billing", "accounts", "communications",
}


def _clean_name_token(raw):
    cleaned = re.sub(r'^[,;:|/\\._"\'`()\[\]<>\s-]+|[,;:|/\\"\'`()\[\]<>\s-]+$', "", raw or "").rstrip(".")
    if re.fullmatch(r"[A-Za-z\u00C0-\u024F]{2,}\d+", cleaned):
        cleaned = re.sub(r"\d+$", "", cleaned)
    return cleaned.strip()


def _normalize_word_case(token):
    letters = re.sub(r"[^A-Za-z\u00C0-\u024F]", "", token)
    if not letters:
        return token
    all_upper = len(letters) > 2 and letters == letters.upper() and letters != letters.lower()
    all_lower = len(letters) >= 2 and letters == letters.lower() and letters != letters.upper()
    if not all_upper and not all_lower:
        return token
    return "-".join((p[0].upper() + p[1:].lower()) if p else p for p in token.split("-"))


def _is_initial(token):
    return bool(re.fullmatch(r"(?:[A-Za-z]\.?|[A-Za-z]\.[A-Za-z]\.?)", (token or "").strip()))


def _is_honorific(token):
    return (token or "").strip().lower().rstrip(".") in _HONORIFICS


def _looks_like_suffix(text):
    tokens = [t.lower().rstrip(".") for t in re.split(r"[\s,]+", (text or "").strip()) if t]
    return bool(tokens) and all(t in _NAME_SUFFIXES for t in tokens)


def _strip_annotations(raw):
    text = re.sub(r"<[^>]*@[^>]*>", " ", raw or "")
    text = re.sub(r"\S+@\S+", " ", text)
    text = re.sub(r"\([^)]*\)", " ", text)
    text = re.sub(r"\[[^\]]*\]", " ", text)
    if "/" in text:
        before = text.split("/", 1)[0].strip()
        if before:
            text = before
    return re.sub(r"\s+", " ", re.sub(r"[;|]+", " ", text)).strip()


def _split_name(full_name, first_name="", last_name=""):
    full = _clean(full_name)
    first = _clean(first_name)
    last = _clean(last_name)
    if full:
        cleaned = _strip_annotations(full)
        if cleaned:
            compact = re.sub(r"\s+\.+$", "", cleaned).strip()
            if " " not in compact and "," not in compact and ("." in compact or "_" in compact):
                parts = [
                    _normalize_word_case(_clean_name_token(p))
                    for p in re.split(r"[._]+", compact)
                    if p
                ]
                parts = [p for p in parts if re.fullmatch(r"[A-Za-z\u00C0-\u024F]{2,}", p)]
                if parts:
                    return full, parts[0], " ".join(parts[1:]) if len(parts) > 1 else ""
            if "," in cleaned:
                left_raw, right_raw = [s.strip() for s in cleaned.split(",", 1)]
                right_raw = right_raw.replace(",", " ").strip()
                left_tokens = [t for t in left_raw.split() if t]
                first_left_word = re.sub(r"[^a-z]", "", (left_tokens[0] if left_tokens else "").lower())
                if (
                    1 <= len(left_tokens) <= 3
                    and right_raw
                    and first_left_word not in _NON_PERSON_COMMA_PREFIXES
                    and not _looks_like_suffix(right_raw)
                ):
                    r_tokens = [t for t in right_raw.split() if t]
                    while len(r_tokens) > 1 and _is_honorific(r_tokens[0]):
                        r_tokens.pop(0)
                    if len(r_tokens) >= 3 and _is_initial(r_tokens[0]) and len(re.sub(r"[^A-Za-z\u00C0-\u024F]", "", _clean_name_token(r_tokens[1]))) >= 2:
                        p_first = _normalize_word_case(_clean_name_token(r_tokens[1]))
                    elif r_tokens:
                        p_first = _normalize_word_case(_clean_name_token(r_tokens[0]))
                    else:
                        p_first = ""
                    p_last = " ".join(
                        t.upper() if _is_initial(t) else _normalize_word_case(_clean_name_token(t))
                        for t in left_tokens
                    ).strip()
                    if p_first:
                        return full, p_first, p_last
            tokens = [t for t in cleaned.replace(",", " ").split() if t and t not in ("-", ".")]
            while len(tokens) > 1 and _looks_like_suffix(tokens[-1]):
                tokens.pop()
            while len(tokens) > 1 and _is_honorific(tokens[0]):
                tokens.pop(0)
            if tokens:
                if len(tokens) >= 3 and _is_initial(tokens[0]) and len(re.sub(r"[^A-Za-z\u00C0-\u024F]", "", _clean_name_token(tokens[1]))) >= 2:
                    p_first = _normalize_word_case(_clean_name_token(tokens[1]))
                    rest = tokens[2:]
                else:
                    p_first = _normalize_word_case(_clean_name_token(tokens[0]))
                    rest = tokens[1:]
                cleaned_rest = [
                    t.upper() if _is_initial(t) else _normalize_word_case(_clean_name_token(t))
                    for t in rest
                ]
                cleaned_rest = [t for t in cleaned_rest if t]
                p_last = cleaned_rest[-1] if cleaned_rest else ""
                if p_first and not _is_honorific(p_first):
                    return full, p_first, p_last
        elif "@" in full:
            return full, "", ""
    if first and "@" in first:
        first = ""
    if last and "@" in last:
        last = ""
    if first:
        first = _normalize_word_case(_clean_name_token(_strip_annotations(first)))
    if last:
        last = _normalize_word_case(_clean_name_token(_strip_annotations(last)))
    return full, first, last


def map_lead(row, synced_at):
    source = {str(key): str(value if value is not None else "") for key, value in row.items()}
    value = lambda name: source.get(name, "").strip()
    return {
        "close_lead_id": value("id"), "company_name": value("lead_name") or value("display_name"),
        "company_url": value("url"), "contact_name": value("primary_contact_name"),
        "first_name": value("primary_contact_first_name"), "last_name": value("primary_contact_last_name"),
        "contact_title": value("primary_contact_title"), "email": value("primary_contact_primary_email"),
        "lead_status": value("status_label"), "industry": value("custom.Industry"),
        "source_data": source, "last_synced_at": synced_at,
    }


def map_lead_json(lead, synced_at):
    if not isinstance(lead, dict):
        raise SyncFailure("Close JSON export contains a non-object lead entry.")
    lead_id = _clean(lead.get("id"))
    company_name = _clean(lead.get("name")) or _clean(lead.get("lead_name")) or _clean(lead.get("display_name"))
    company_url = _clean(lead.get("url"))
    html_url = _clean(lead.get("html_url"))
    description = _clean(lead.get("description"))
    lead_status = _clean(lead.get("status_label"))
    created_by_name = _clean(lead.get("created_by_name"))
    updated_by_name = _clean(lead.get("updated_by_name"))
    custom = lead.get("custom") if isinstance(lead.get("custom"), dict) else {}

    def custom_value(field):
        dotted = lead.get("custom." + field)
        raw = dotted if dotted is not None else custom.get(field)
        return _clean(raw)

    industry = custom_value("Industry")
    referral_source = custom_value("Referral Source")
    job_function = custom_value("Job_Function")
    seniority_level = custom_value("Seniority_Level")

    raw_addresses = lead.get("addresses") if isinstance(lead.get("addresses"), list) else []
    first_address = raw_addresses[0] if raw_addresses and isinstance(raw_addresses[0], dict) else {}
    country = _clean(first_address.get("country"))
    city = _clean(first_address.get("city"))
    state = _clean(first_address.get("state"))

    raw_opps = [o for o in (lead.get("opportunities") or []) if isinstance(o, dict)] if isinstance(lead.get("opportunities"), list) else []
    has_opportunity = len(raw_opps) > 0
    opportunity_count = len(raw_opps)
    opportunity_stages = sorted({_clean(o.get("status_label")) for o in raw_opps if _clean(o.get("status_label"))})
    opportunity_status_types = sorted({_clean(o.get("status_type")).lower() for o in raw_opps if _clean(o.get("status_type"))})
    opportunity_owners = sorted({_clean(o.get("user_name")) for o in raw_opps if _clean(o.get("user_name"))})
    active_opps = [
        (idx, _clean(o.get("date_updated")), _clean(o.get("status_label")))
        for idx, o in enumerate(raw_opps)
        if _clean(o.get("status_type")).lower() == "active" and _clean(o.get("status_label"))
    ]
    active_opps.sort(key=lambda item: (item[1] != "", item[1], -item[0]), reverse=True)
    active_opportunity_stage = active_opps[0][2] if active_opps else ""
    owners = sorted({name for name in ([created_by_name] + opportunity_owners) if name})

    raw_contacts = lead.get("contacts")
    if raw_contacts is None:
        raw_contacts = []
    if not isinstance(raw_contacts, list):
        raise SyncFailure(f"Close JSON export has invalid contacts list for {lead_id or 'lead'}.")

    contact_rows = []
    for index, contact in enumerate(raw_contacts):
        if not isinstance(contact, dict):
            raise SyncFailure(f"Close JSON export has invalid contact object for {lead_id or 'lead'}.")
        contact_id = _clean(contact.get("id")) or f"{lead_id}_c{index}"
        full_name, first_name, last_name = _split_name(
            contact.get("name"), contact.get("first_name"), contact.get("last_name")
        )
        title = _clean(contact.get("title"))
        is_primary = index == 0
        raw_phones = [p for p in (contact.get("phones") or []) if isinstance(p, dict)] if isinstance(contact.get("phones"), list) else []
        primary_phone = next(
            (val for p in raw_phones if (val := _clean(p.get("phone_formatted")) or _clean(p.get("phone")))),
            "",
        )
        has_phone = bool(primary_phone)
        raw_urls = [u for u in (contact.get("urls") or []) if isinstance(u, dict)] if isinstance(contact.get("urls"), list) else []
        linkedin_url = next(
            (val for u in raw_urls if "linkedin.com" in (val := _clean(u.get("url"))).lower()),
            "",
        )
        contact_created_at = _clean(contact.get("date_created"))
        contact_updated_at = _clean(contact.get("date_updated"))
        raw_emails = contact.get("emails")
        if raw_emails is None:
            raw_emails = []
        if not isinstance(raw_emails, list):
            raise SyncFailure(f"Close JSON export has invalid emails list for {contact_id}.")
        seen_emails = {}
        emitted = 0
        for item in raw_emails:
            if isinstance(item, dict):
                addr = _clean(item.get("email"))
                email_type = _clean(item.get("type"))
                is_unsubscribed = bool(item.get("is_unsubscribed"))
            elif isinstance(item, str):
                addr = item.strip()
                email_type = ""
                is_unsubscribed = False
            else:
                continue
            if not addr:
                continue
            norm = addr.lower()
            if norm in seen_emails:
                if is_unsubscribed:
                    seen_emails[norm]["is_unsubscribed"] = True
                continue
            row = {
                "close_contact_id": contact_id,
                "contact_name": full_name,
                "first_name": first_name,
                "last_name": last_name,
                "contact_title": title,
                "email": addr,
                "email_type": email_type,
                "is_primary_contact": is_primary,
                "is_unsubscribed": is_unsubscribed,
                "has_phone": has_phone,
                "primary_phone": primary_phone,
                "phones": raw_phones,
                "linkedin_url": linkedin_url,
                "urls": raw_urls,
                "contact_created_at": contact_created_at,
                "contact_updated_at": contact_updated_at,
            }
            seen_emails[norm] = row
            contact_rows.append(row)
            emitted += 1
        if emitted == 0:
            contact_rows.append({
                "close_contact_id": contact_id,
                "contact_name": full_name,
                "first_name": first_name,
                "last_name": last_name,
                "contact_title": title,
                "email": "",
                "email_type": "",
                "is_primary_contact": is_primary,
                "is_unsubscribed": False,
                "has_phone": has_phone,
                "primary_phone": primary_phone,
                "phones": raw_phones,
                "linkedin_url": linkedin_url,
                "urls": raw_urls,
                "contact_created_at": contact_created_at,
                "contact_updated_at": contact_updated_at,
            })

    primary = contact_rows[0] if contact_rows else {}
    source_data = dict(lead)
    source_data["id"] = lead_id
    if lead.get("date_created") is not None:
        source_data["date_created"] = _clean(lead.get("date_created"))
    return {
        "close_lead_id": lead_id,
        "company_name": company_name,
        "company_url": company_url,
        "contact_name": primary.get("contact_name", ""),
        "first_name": primary.get("first_name", ""),
        "last_name": primary.get("last_name", ""),
        "contact_title": primary.get("contact_title", ""),
        "email": primary.get("email", ""),
        "lead_status": lead_status,
        "industry": industry,
        "created_by_name": created_by_name,
        "updated_by_name": updated_by_name,
        "html_url": html_url,
        "description": description,
        "referral_source": referral_source,
        "job_function": job_function,
        "seniority_level": seniority_level,
        "country": country,
        "city": city,
        "state": state,
        "has_opportunity": has_opportunity,
        "opportunity_count": opportunity_count,
        "active_opportunity_stage": active_opportunity_stage,
        "opportunity_stages": opportunity_stages,
        "opportunity_status_types": opportunity_status_types,
        "opportunity_owners": opportunity_owners,
        "owners": owners,
        "source_data": source_data,
        "contacts": contact_rows,
        "last_synced_at": synced_at,
    }


def _iter_json_leads(incoming):
    first = ""
    while True:
        ch = incoming.read(1)
        if not ch:
            break
        if not ch.isspace():
            first = ch
            break
    incoming.seek(0)
    if first == "[":
        data = json.load(incoming)
        if not isinstance(data, list):
            raise SyncFailure("Close JSON export must be a list of leads.")
        for item in data:
            yield item
    elif first == "{":
        content = incoming.read().strip()
        try:
            single = json.loads(content)
        except ValueError:
            # Newline-delimited JSON objects (NDJSON).
            for line in content.splitlines():
                line = line.strip()
                if not line:
                    continue
                yield json.loads(line)
        else:
            if isinstance(single, dict) and isinstance(single.get("data"), list):
                for item in single["data"]:
                    yield item
            else:
                yield single
    else:
        raise SyncFailure("Close JSON export is empty or malformed.")


def file_hash(path, heartbeat):
    digest = hashlib.sha256(); count = 0
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            count += len(chunk)
            if count > MAX_EXPORT_BYTES:
                raise SyncFailure("Cached export exceeds the import limit.")
            digest.update(chunk); heartbeat()
    return digest.hexdigest()


def prepare_records(source, destination, synced_at, heartbeat, suffix):
    """Validate the entire Close export (JSON or legacy CSV) before any database batch is written."""
    temporary = destination.with_name(destination.name + "." + suffix + ".tmp")
    seen = set(); total = 0
    csv.field_size_limit(4 * 1024 * 1024)
    try:
        with source.open("r", encoding="utf-8-sig", newline="") as incoming:
            head = incoming.read(64).lstrip()
            is_json = head.startswith("[") or head.startswith("{")
        with source.open("r", encoding="utf-8-sig", newline="") as incoming, temporary.open("w", encoding="utf-8") as output:
            if is_json:
                for number, lead in enumerate(_iter_json_leads(incoming), 1):
                    record = map_lead_json(lead, synced_at)
                    lead_id = record["close_lead_id"]
                    if not lead_id:
                        raise SyncFailure(f"Close lead ID is missing at record {number}.")
                    if lead_id in seen:
                        raise SyncFailure(f"Duplicate Close lead ID at record {number}.")
                    seen.add(lead_id); total += 1
                    output.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
                    heartbeat()
            else:
                rows = csv.DictReader(incoming, strict=True)
                if not rows.fieldnames or "id" not in rows.fieldnames or len(set(rows.fieldnames)) != len(rows.fieldnames):
                    raise SyncFailure("Close export is missing its id header or contains duplicate columns.")
                for number, row in enumerate(rows, 1):
                    if None in row:
                        raise SyncFailure(f"Malformed Close CSV at row {number}.")
                    record = map_lead(row, synced_at)
                    lead_id = record["close_lead_id"]
                    if not lead_id:
                        raise SyncFailure(f"Close lead ID is missing at row {number}.")
                    if lead_id in seen:
                        raise SyncFailure(f"Duplicate Close lead ID at row {number}.")
                    seen.add(lead_id); total += 1
                    output.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
                    heartbeat()
            if not total:
                raise SyncFailure("Close lead dump is empty. Nothing was written.")
            output.flush(); os.fsync(output.fileno())
        heartbeat(force=True)
        temporary.replace(destination)
        return total
    except (UnicodeError, csv.Error, ValueError):
        raise SyncFailure("Close export contains invalid UTF-8, JSON, or malformed CSV.") from None
    finally:
        temporary.unlink(missing_ok=True)


class Worker:
    def __init__(self, db, close, cache, wait_seconds=300, batch_size=200, stopping=lambda: False):
        if not 1 <= wait_seconds or not 1 <= batch_size <= 1000:
            raise ValueError("Invalid export wait or batch size")
        self.db, self.close, self.cache = db, close, Path(cache)
        self.wait_seconds, self.batch_size, self.stopping = wait_seconds, batch_size, stopping
        self.job = None; self.last_heartbeat = 0
        self.cache.mkdir(parents=True, exist_ok=True)

    def update(self, operation, data=None):
        result = self.db.rpc("update_close_lead_sync", {"p_job_id": self.job["id"], "p_token": self.job["lease_token"], "p_operation": operation, "p_data": data or {}})
        if not isinstance(result, dict) or result.get("id") != self.job["id"]:
            raise SyncFailure("Database returned an invalid sync checkpoint.", True)
        self.job = result; self.last_heartbeat = time.monotonic()
        return result

    def heartbeat(self, force=False):
        if self.stopping():
            raise LeaseLost()  # Leave the durable checkpoint for the next worker.
        if force or time.monotonic() - self.last_heartbeat >= 30:
            self.update("heartbeat")

    def wait_export(self):
        deadline = time.monotonic() + self.wait_seconds
        while True:
            self.heartbeat()
            result = self.close.export(self.job["export_id"])
            if result.get("status") == "error":
                raise SyncFailure("Close could not generate this export. Start a fresh sync.")
            if result.get("status") == "done" and result.get("download_url"):
                return result["download_url"]
            if time.monotonic() >= deadline:
                raise SyncFailure("Close export is still processing. The saved export will be checked again.", True)
            time.sleep(min(3, max(0, deadline - time.monotonic())))

    def process(self, job):
        UUID(job["id"]); UUID(job["lease_token"])
        self.job = job; self.last_heartbeat = time.monotonic()
        self.heartbeat(force=True)
        source = self.cache / (job["id"] + ".csv")
        records = self.cache / (job["id"] + ".jsonl")
        token = job["lease_token"]
        if self.job["phase"] == "exporting":
            if not self.job.get("export_id"):
                self.update("export", {"export_id": self.close.create_export()})
            url = self.wait_export()
            self.update("download")
        else:
            url = None
        valid_cache = source.exists()
        if valid_cache and self.job.get("csv_sha256"):
            valid_cache = file_hash(source, self.heartbeat) == self.job["csv_sha256"]
        if not valid_cache:
            url = url or self.wait_export()
            self.close.download(url, source, self.heartbeat, token)
        digest = file_hash(source, self.heartbeat)
        if self.job.get("csv_sha256") and self.job["csv_sha256"] != digest:
            raise SyncFailure("Export contents changed. Start a fresh sync instead of resuming.")
        total = prepare_records(source, records, self.job["synced_at"], self.heartbeat, token)
        self.update("prepared", {"total_rows": total, "csv_sha256": digest})
        offset = self.job["rows_processed"]
        with records.open(encoding="utf-8") as incoming:
            remaining = itertools.islice(incoming, offset, None)
            while True:
                batch = [json.loads(line) for line in itertools.islice(remaining, self.batch_size)]
                if not batch:
                    break
                self.heartbeat()
                result = self.db.rpc("import_close_lead_batch", {"p_job_id": self.job["id"], "p_token": self.job["lease_token"], "p_offset": offset, "p_rows": batch})
                if not isinstance(result, dict) or result.get("rows_processed") != offset + len(batch):
                    raise SyncFailure("Database returned an invalid batch checkpoint.", True)
                self.job = result; self.last_heartbeat = time.monotonic(); offset = result["rows_processed"]
                LOG.info("sync_progress job=%s rows=%s total=%s", self.job["id"], offset, total)
        self.update("complete")
        source.unlink(missing_ok=True); records.unlink(missing_ok=True)
        LOG.info("sync_completed job=%s rows=%s", self.job["id"], total)

    def run_once(self):
        job = self.db.rpc("claim_close_lead_sync", {})
        if job is None:
            return False
        try:
            self.process(job)
        except LeaseLost:
            LOG.info("sync_lease_released job=%s", job["id"])
        except SyncFailure as error:
            try:
                self.update("failure", {"error": str(error), "retryable": error.retryable, "delay_seconds": error.delay})
            except (LeaseLost, SyncFailure):
                LOG.warning("sync_checkpoint_pending job=%s", job["id"])
            LOG.warning("sync_interrupted job=%s retryable=%s", job["id"], error.retryable)
        except OSError:
            # Preserve cache/checkpoints; never reset an uncertain import offset.
            try:
                self.update("failure", {"error": "Sync worker storage failed. Check its persistent volume.", "retryable": True})
            except (LeaseLost, SyncFailure):
                pass
            LOG.warning("sync_storage_failed job=%s", job["id"])
        return True

    def cleanup_completed(self):
        files = {}
        for path in self.cache.iterdir():
            if not re.fullmatch(r"[A-Fa-f0-9-]{36}\.(?:csv|jsonl)(?:\.[A-Fa-f0-9-]{36}\.(?:download|decoded|tmp))?", path.name):
                continue
            identifier = path.name.split(".")[0]
            try:
                UUID(identifier)
            except ValueError:
                continue
            if path.is_file():
                files.setdefault(identifier, []).append(path)
        ids = list(files)
        for offset in range(0, len(ids), 100):
            for identifier in self.db.completed(ids[offset:offset + 100]):
                # Completed jobs cannot be resumed through the API. Failed and
                # active job caches are kept for deterministic recovery.
                for path in files.get(identifier, []):
                    path.unlink(missing_ok=True)


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    stopping = False
    def stop(*_):
        nonlocal stopping
        stopping = True
    signal.signal(signal.SIGTERM, stop); signal.signal(signal.SIGINT, stop)
    db = Database(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    close = Close(os.environ["CLOSE_API_KEY"])
    worker = Worker(db, close, os.environ.get("SYNC_CACHE_DIR", "/data/close-sync"), int(os.environ.get("CLOSE_EXPORT_WAIT_SECONDS", "300")), int(os.environ.get("SYNC_BATCH_SIZE", "200")), lambda: stopping)
    LOG.info("sync_worker_started")
    cleanup_at = 0
    while not stopping:
        if time.monotonic() >= cleanup_at:
            try:
                worker.cleanup_completed()
            except (SyncFailure, OSError):
                LOG.warning("sync_cache_cleanup_pending")
            cleanup_at = time.monotonic() + 3600
        try:
            worker.run_once()
        except (SyncFailure, LeaseLost, OSError, ValueError):
            LOG.warning("sync_poll_failed; check database, migration 010, and worker configuration")
        for _ in range(5):
            if stopping:
                break
            time.sleep(1)
    LOG.info("sync_worker_stopped")


if __name__ == "__main__":
    main()
