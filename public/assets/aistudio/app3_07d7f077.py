import os
import io
import re
import shutil
import html
import base64
import json
import time
import uuid
import random
import datetime
import hashlib
import threading
from types import SimpleNamespace
from dataclasses import dataclass, replace
from concurrent.futures import ThreadPoolExecutor, as_completed

import streamlit as st
from openai import (
    OpenAI,
    RateLimitError,
    APIConnectionError,
    APITimeoutError,
    APIStatusError,
)
from qdrant_client import QdrantClient, models

import assistant

# =====================================================
# PAGE SETUP
# =====================================================

st.set_page_config(page_title="F2 Lender Assistant", page_icon="🏦", layout="wide",
                   initial_sidebar_state="expanded")

COLLECTION_NAME = "excel_knowledge"
VECTOR_DIRECTORY = "./qdrant_storage"
EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"
CACHE_DIR = "./.map_cache"
KB_DIR = "./knowledge_base"          # persistent "trained" knowledge (digests)
CHAT_FILE = "./chat_memory.json"     # old single-conversation file (imported once)
CHATS_FILE = "./chats.json"          # all saved conversations
SETTINGS_FILE = "./settings.json"    # settings saved from the Settings page
KB_DIGEST_CAP = 24_000                # digests under this size skip the extra LLM reduce call
KB_PROMPT_VERSION = "kb-v2"
KB_FIELDS = ["source_id", "file_name", "file_path", "sheet_name", "start_row", "end_row", "text"]
GENERIC_QUESTION = (
    "Create a comprehensive knowledge digest of this Excel data: the purpose of the sheet, "
    "its columns/fields, the entities involved, totals and key figures, date ranges, "
    "notable patterns, anomalies and discrepancies. Preserve exact numbers, identifiers "
    "and Excel row references so later questions can be answered from this digest."
)
BASE_URL = "https://integrate.api.nvidia.com/v1"
UPLOAD_DIR = "./uploaded_files"      # raw files added in the app (kept until you delete them)
FILE_TYPES = ["xlsx", "xlsm", "xls", "csv", "pdf", "docx", "txt", "md", "json", "png", "jpg", "jpeg", "webp"]
CHUNK_CHARS = 1500

os.makedirs(CACHE_DIR, exist_ok=True)
os.makedirs(KB_DIR, exist_ok=True)


@dataclass(frozen=True)
class Settings:
    api_key: str
    model: str
    max_workers: int
    max_context_chars: int
    map_max_tokens: int
    reduce_max_tokens: int
    final_max_tokens: int
    semantic_top_k: int          # 0 = every vector
    quick_top_k: int             # raw excerpts used by Quick Ask
    rpm_limit: int               # max API requests per minute (0 = unlimited)
    kb_model: str                # model used only for building the knowledge base ("" = same as LLM)
    kb_workers: int              # concurrency for the KB build
    kb_batch_chars: int          # chars per KB map call (smaller = more parallel, faster calls)
    kb_map_tokens: int           # output cap per KB call
    scroll_page_size: int
    api_timeout: int
    max_retries: int
    # ---- conversation memory ----
    memory_enabled: bool         # use previous turns as context
    memory_turns: int            # most recent turns kept verbatim (older ones are summarized)
    memory_chars: int            # max chars of history placed in a prompt
    memory_answer_chars: int     # max chars kept of each previous answer
    rewrite_followups: bool      # rewrite follow-ups into standalone questions for retrieval


# =====================================================
# CACHED RESOURCES
# =====================================================

@st.cache_resource(show_spinner="Connecting to Qdrant...")
def get_qdrant(path: str) -> QdrantClient:
    # Local-mode Qdrant allows one process per folder, so keep a single client.
    return QdrantClient(path=path)


@st.cache_resource(show_spinner="Loading embedding model...")
def get_embedding_model():
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer(EMBEDDING_MODEL)


@st.cache_resource
def get_llm(api_key: str, timeout: int) -> OpenAI:
    return OpenAI(base_url=BASE_URL, api_key=api_key, timeout=timeout, max_retries=0)


# =====================================================
# QDRANT HELPERS
# =====================================================

def get_total_vectors(client):
    return client.count(collection_name=COLLECTION_NAME, exact=False).count


def scroll_all_records(client, page_size, scroll_filter=None, payload_fields=True, on_progress=None):
    records, offset = [], None
    while True:
        page, next_offset = client.scroll(
            collection_name=COLLECTION_NAME,
            scroll_filter=scroll_filter,
            limit=page_size,
            offset=offset,
            with_payload=payload_fields,
            with_vectors=False,
        )
        records.extend(page)
        if on_progress:
            on_progress(len(records))
        if next_offset is None:
            break
        offset = next_offset
    return records


def retrieve_semantic_data(client, top_k, question, source_ids=None):
    query_vector = get_embedding_model().encode(
        question, normalize_embeddings=True, convert_to_numpy=True
    ).tolist()
    total = get_total_vectors(client)
    limit = total if top_k == 0 else min(top_k, total)
    qfilter = None
    if source_ids:
        qfilter = models.Filter(must=[models.FieldCondition(
            key="source_id", match=models.MatchAny(any=list(source_ids)))])
    result = client.query_points(
        collection_name=COLLECTION_NAME,
        query=query_vector,
        query_filter=qfilter,
        limit=limit,
        with_payload=True,
        with_vectors=False,
    )
    return result.points, total


@st.cache_data(show_spinner="Discovering workbooks...")
def discover_sources(_client, page_size: int):
    records = scroll_all_records(
        _client, page_size,
        payload_fields=["source_id", "file_name", "file_path", "sheet_name"],
    )
    sources = {}
    for point in records:
        data = point.payload or {}
        sid = data.get("source_id")
        if not sid:
            continue
        if sid not in sources:
            sources[sid] = {
                "source_id": sid,
                "file_name": data.get("file_name"),
                "file_path": data.get("file_path"),
                "sheet_chunks": {},
                "chunks": 0,
            }
        sheet = data.get("sheet_name")
        if sheet:
            sc = sources[sid]["sheet_chunks"]
            sc[sheet] = sc.get(sheet, 0) + 1
        sources[sid]["chunks"] += 1
    out = sorted(sources.values(), key=lambda s: ((s["file_name"] or "").lower(), s["source_id"]))
    for s in out:
        s["sheets"] = sorted(s["sheet_chunks"])
    return out


def retrieve_complete_records(client, cfg, source_id, sheet_name=None, on_progress=None):
    conditions = [models.FieldCondition(key="source_id", match=models.MatchValue(value=source_id))]
    if sheet_name:
        conditions.append(
            models.FieldCondition(key="sheet_name", match=models.MatchValue(value=sheet_name))
        )
    return scroll_all_records(client, cfg.scroll_page_size, models.Filter(must=conditions), on_progress=on_progress)


# =====================================================
# UPLOADED FILES (stored on disk and indexed in Qdrant)
# =====================================================

@st.cache_resource(show_spinner="Loading text reader for images...")
def get_ocr():
    from rapidocr_onnxruntime import RapidOCR
    return RapidOCR()


def ocr_image(data):
    result, _ = get_ocr()(data)
    return "\n".join(line[1] for line in (result or []))


def extract_sections(name, data):
    """Returns [(section name, [(row or line number, text), ...])]."""
    ext = name.rsplit(".", 1)[-1].lower()

    def lines(text):
        return [(n, t.strip()) for n, t in enumerate(text.splitlines(), 1) if t.strip()]

    if ext in ("xlsx", "xlsm", "xls", "csv"):
        import pandas as pd
        if ext == "csv":
            try:
                frames = {"CSV": pd.read_csv(io.BytesIO(data), header=None, dtype=str, sep=None,
                                             engine="python", encoding="utf-8-sig")}
            except UnicodeDecodeError:
                frames = {"CSV": pd.read_csv(io.BytesIO(data), header=None, dtype=str, sep=None,
                                             engine="python", encoding="cp1252")}
        else:
            frames = pd.read_excel(io.BytesIO(data), sheet_name=None, header=None, dtype=str)
        out = []
        for sheet, df in frames.items():
            rows = []
            for n, values in enumerate(df.fillna("").values.tolist(), 1):
                cells = [str(v).strip() for v in values]
                if any(cells):
                    rows.append((n, " | ".join(cells)))
            if rows:  # repeat the first row (usually headings) in every chunk
                out.append((str(sheet), rows))
        return out
    if ext == "pdf":
        from pypdf import PdfReader
        out, scanned = [], None
        for n, page in enumerate(PdfReader(io.BytesIO(data)).pages, 1):
            text = (page.extract_text() or "").strip()
            if not text:  # scanned page: read it as an image
                import pypdfium2
                scanned = scanned or pypdfium2.PdfDocument(data)
                buf = io.BytesIO()
                scanned[n - 1].render(scale=2).to_pil().save(buf, format="PNG")
                text = ocr_image(buf.getvalue())
            if text.strip():
                out.append((f"Page {n}", lines(text)))
        return out
    if ext == "docx":
        from docx import Document
        doc = Document(io.BytesIO(data))
        parts = [p.text for p in doc.paragraphs]
        parts += [" | ".join(c.text.strip() for c in r.cells) for t in doc.tables for r in t.rows]
        text = "\n".join(parts)
        return [("Document", lines(text))] if text.strip() else []
    if ext in ("png", "jpg", "jpeg", "webp"):
        text = ocr_image(data)
        return [("Image text", lines(text))] if text.strip() else []
    text = data.decode("utf-8", errors="replace")
    return [("Text", lines(text))] if text.strip() else []


def chunk_sections(name, sections):
    table = name.rsplit(".", 1)[-1].lower() in ("xlsx", "xlsm", "xls", "csv")
    chunks = []
    for section, rows in sections:
        header = rows[0][1] if table else ""
        current, size = [], 0
        for n, text in rows:
            if current and size + len(text) > CHUNK_CHARS:
                chunks.append((section, current, header))
                current, size = [], 0
            current.append((n, text))
            size += len(text)
        if current:
            chunks.append((section, current, header))
    out = []
    for section, rows, header in chunks:
        body = "\n".join(f"Row {n}: {t}" if table else t for n, t in rows)
        if header and rows[0][1] != header:
            body = f"Columns: {header}\n{body}"
        out.append({"sheet_name": section, "start_row": rows[0][0], "end_row": rows[-1][0], "text": body})
    return out


def load_uploads():
    try:
        with open(os.path.join(UPLOAD_DIR, "index.json"), "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save_uploads(index):
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    path = os.path.join(UPLOAD_DIR, "index.json")
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=2)
    os.replace(path + ".tmp", path)


def ingest_file(client, name, data):
    """Save the raw file, index its text and return (source_id, message)."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", os.path.basename(name)).strip(" .") or "file"
    digest = hashlib.sha256(data).hexdigest()[:16]
    sid = f"upload:{digest}"
    index = load_uploads()
    if sid in index:
        return sid, f"{index[sid]['name']} is already stored."

    chunks = chunk_sections(name, extract_sections(name, data))
    if not chunks:
        raise ValueError("No readable text found. For photos, use a sharp, well-lit, straight shot.")
    folder = os.path.join(UPLOAD_DIR, digest)
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, name)
    with open(path, "wb") as f:
        f.write(data)

    vectors = get_embedding_model().encode(
        [f"{name} {c['sheet_name']}\n{c['text']}" for c in chunks],
        normalize_embeddings=True, convert_to_numpy=True)
    points = [
        models.PointStruct(
            id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"{sid}/{i}")), vector=v.tolist(),
            payload={"source_id": sid, "file_name": name, "file_path": path, **c})
        for i, (c, v) in enumerate(zip(chunks, vectors))
    ]
    for i in range(0, len(points), 128):
        client.upsert(collection_name=COLLECTION_NAME, points=points[i:i + 128])

    # Small files need no model call to be usable in Quick Ask: the full text is the digest.
    sheets = {}
    for c in chunks:
        v = sheets.setdefault(c["sheet_name"], {"digest": "", "chunks": 0, "failed_batches": []})
        v["digest"] += c["text"] + "\n"
        v["chunks"] += 1
    whole = "\n\n".join(f"[Sheet: {n}]\n{v['digest']}" for n, v in sheets.items())
    ready = len(whole) <= KB_DIGEST_CAP
    if ready:
        save_kb(sid, {"source_id": sid, "file_name": name, "file_path": path, "model": "raw text",
                      "built_at": _now(), "complete": True, "wb_is_concat": True,
                      "workbook_digest": whole, "sheets": sheets})
    index[sid] = {"name": name, "path": path, "added": _now(), "chunks": len(chunks)}
    save_uploads(index)
    note = "ready for Quick Ask" if ready else "large file: build it on the Knowledge Base page to use Quick Ask"
    return sid, f"{name} stored ({note})."


def ingest_many(client, files):
    """files: uploaded file objects. Returns (stored source ids, messages, errors)."""
    ids, done, errors = [], [], []
    with st.spinner("Reading and storing files..."):
        for f in files:
            try:
                sid, msg = ingest_file(client, f.name, f.getvalue())
                ids.append(sid)
                done.append(msg)
            except ImportError as e:
                errors.append(f"{f.name}: a package is missing ({e.name}). Run: pip install -r requirements_files.txt")
            except Exception as e:
                errors.append(f"{f.name}: {type(e).__name__}: {e}")
    if ids:
        discover_sources.clear()
        chosen = st.session_state.get("_scope", {}).get("quick")
        if chosen is not None:
            chosen.extend(i for i in ids if i not in chosen)
    return ids, done, errors


def delete_upload(client, sid):
    index = load_uploads()
    info = index.pop(sid, None)
    if not info:
        return
    client.delete(collection_name=COLLECTION_NAME, points_selector=models.FilterSelector(filter=models.Filter(
        must=[models.FieldCondition(key="source_id", match=models.MatchValue(value=sid))])))
    shutil.rmtree(os.path.dirname(info["path"]), ignore_errors=True)
    if os.path.exists(kb_file(sid)):
        os.remove(kb_file(sid))
    save_uploads(index)
    discover_sources.clear()


def show_upload_messages():
    done, errors = st.session_state.pop("_upload_msgs", ([], []))
    for m in done:
        st.success(m)
    for m in errors:
        st.error(m)


def render_uploader(client, key):
    with st.form(f"upload_{key}", clear_on_submit=True, border=False):
        files = st.file_uploader("Raw files", type=FILE_TYPES, accept_multiple_files=True)
        go = st.form_submit_button("Store files", type="primary")
    if go and files:
        _, done, errors = ingest_many(client, files)
        st.session_state["_upload_msgs"] = (done, errors)
        st.rerun()


def chat_file_ids():
    """Files attached anywhere in the open chat, still in storage."""
    index = load_uploads()
    ids = []
    for t in st.session_state.get("chat", []):
        for sid in (t.get("meta") or {}).get("files", []):
            if sid in index and sid not in ids:
                ids.append(sid)
    return ids


def attach_to_chat(client, files, question=""):
    """Store files and link them to the open chat. With no question, just confirm."""
    ids, done, errors = ingest_many(client, files)
    if errors:
        st.session_state["_upload_msgs"] = (done, errors)
    if not ids:
        return []
    cid = st.session_state.get("active_id")
    index = load_uploads()
    # applied before the file picker is drawn on the next run
    st.session_state.setdefault(f"new_files_{cid}", []).extend(ids)
    if not question:
        names = ", ".join(index[i]["name"] for i in ids)
        add_turn(f"📎 Attached: {names}",
                 f"I've stored **{names}**. What would you like me to do with it? "
                 "For example: summarise it, extract the key conditions, or compare it with a lender policy.",
                 "Assistant", {"files": ids}, f"📎 Attached: {names}")
    return ids


def render_chat_files(client):
    """File picker and camera above the chat. Returns the files questions should use."""
    cid = st.session_state.get("active_id")
    index = load_uploads()
    ids = chat_file_ids()
    selected = []
    if ids:
        key = f"use_files_{cid}"
        new = st.session_state.pop(f"new_files_{cid}", [])
        if key not in st.session_state:
            st.session_state[key] = ids
        else:
            st.session_state[key] = [i for i in dict.fromkeys(st.session_state[key] + new) if i in ids]
        selected = st.multiselect("📎 Answer from these attached files (clear to use the mode above)",
                                  ids, format_func=lambda i: index[i]["name"], key=key)
    if st.toggle("📷 Use camera", key="use_camera"):
        shot = st.camera_input("Photograph a document", key=f"cam_{cid}")
        if shot and st.button("Add photo to chat", type="primary"):
            shot.name = f"camera_{time.strftime('%Y%m%d_%H%M%S')}.jpg"
            if attach_to_chat(client, [shot]):
                st.rerun()
    show_upload_messages()
    return selected


# =====================================================
# BATCH PREPARATION
# =====================================================

def sort_key(point):
    d = point.payload or {}
    return (d.get("file_name") or "", d.get("sheet_name") or "", d.get("start_row") or 0)


def create_batches(records, max_chars):
    records = sorted(records, key=sort_key)
    batches, pieces, size, count, last_key = [], [], 0, 0, None

    for point in records:
        d = point.payload or {}
        key = (d.get("file_name"), d.get("file_path"), d.get("sheet_name"))
        header = f"### FILE: {key[0]} | PATH: {key[1]} | SHEET: {key[2]}\n"
        body = f"EXCEL ROWS {d.get('start_row')}-{d.get('end_row')}:\n{d.get('text', '')}"
        piece = (header if key != last_key else "") + body

        if pieces and size + len(piece) > max_chars:
            batches.append(("\n\n".join(pieces), count))
            pieces, size, count = [], 0, 0
            piece = header + body

        pieces.append(piece)
        size += len(piece)
        count += 1
        last_key = key

    if pieces:
        batches.append(("\n\n".join(pieces), count))
    return batches


# =====================================================
# NVIDIA API WITH RETRIES
# =====================================================

class RateLimiter:
    """Shared by all worker threads: spaces requests out, honours Retry-After,
    and automatically slows down after a 429 then speeds back up."""

    def __init__(self):
        self.lock = threading.Lock()
        self.base = 0.0
        self.interval = 0.0
        self.next_time = 0.0
        self.cooldown_until = 0.0

    def configure(self, rpm):
        base = 60.0 / rpm if rpm > 0 else 0.0
        with self.lock:
            if base != self.base:
                self.base = base
                self.interval = base

    def acquire(self):
        with self.lock:
            now = time.time()
            start = max(now, self.next_time, self.cooldown_until)
            self.next_time = start + self.interval
        if start > now:
            time.sleep(start - now)

    def on_rate_limit(self, wait):
        with self.lock:
            now = time.time()
            self.cooldown_until = max(self.cooldown_until, now + wait)
            # Slow down once per burst of 429s, not once per thread.
            if now >= getattr(self, "_last_slowdown", 0.0) + 5.0:
                self._last_slowdown = now
                cap = self.base * 3 if self.base > 0 else 10.0
                self.interval = min(max(self.interval, 0.5) * 1.5, cap)

    def on_success(self):
        with self.lock:
            if self.interval > self.base:
                self.interval = max(self.base, self.interval * 0.9)


LIMITER = RateLimiter()
RATE_LIMIT_RETRIES = 8


def _retry_after(error):
    try:
        value = error.response.headers.get("retry-after")
        return float(value) if value else None
    except Exception:
        return None


def ask_nvidia(cfg, prompt, max_tokens, stream=False, log=None, system=None):
    llm = get_llm(cfg.api_key, cfg.api_timeout)
    LIMITER.configure(cfg.rpm_limit)
    last_error, rate_attempts, other_attempts = None, 0, 0

    while True:
        LIMITER.acquire()
        try:
            response = llm.chat.completions.create(
                model=cfg.model,
                messages=([{"role": "system", "content": system}] if system else [])
                         + [{"role": "user", "content": prompt}],
                temperature=0.1,
                top_p=0.9,
                max_tokens=max_tokens,
                extra_body={"chat_template_kwargs": {"enable_thinking": False}},
                stream=stream,
            )
            LIMITER.on_success()
            return response
        except RateLimitError as e:
            last_error = e
            rate_attempts += 1
            if rate_attempts > RATE_LIMIT_RETRIES:
                break
            wait = _retry_after(e) or min(60, 5 * 2 ** (rate_attempts - 1))
            LIMITER.on_rate_limit(wait + random.uniform(0, 2))  # all threads pause
        except (APIConnectionError, APITimeoutError) as e:
            last_error = e
            other_attempts += 1
            if other_attempts >= cfg.max_retries:
                break
            time.sleep((2 ** other_attempts) + random.uniform(0, 1))
        except APIStatusError as e:
            if e.status_code < 500:
                raise
            last_error = e
            other_attempts += 1
            if other_attempts >= cfg.max_retries:
                break
            time.sleep((2 ** other_attempts) + random.uniform(0, 1))

    raise RuntimeError(f"NVIDIA request failed after retries: {last_error}")


def check_api(cfg, model=None):
    """One cheap request, no retries. Returns (ok, message)."""
    llm = get_llm(cfg.api_key, cfg.api_timeout)
    model = model or cfg.model
    try:
        llm.chat.completions.create(
            model=model, messages=[{"role": "user", "content": "ping"}], max_tokens=1,
            extra_body={"chat_template_kwargs": {"enable_thinking": False}},
        )
        return True, f"OK: key accepted and model `{model}` responded."
    except RateLimitError:
        return True, "Key is valid, but you are currently rate limited (429). Lower the requests-per-minute setting."
    except APIStatusError as e:
        code = e.status_code
        if code == 401:
            return False, ("401: NVIDIA rejected the API key. It is invalid, expired or revoked, or has stray "
                           "spaces. Create a new key at build.nvidia.com and paste it in the sidebar.")
        if code == 403:
            return False, f"403: this key has no access to model `{model}`."
        if code == 404:
            return False, f"404: model `{model}` was not found. Check the model name."
        return False, f"Error {code}: {e}"
    except Exception as e:
        return False, f"{type(e).__name__}: {e}"


# =====================================================
# CONVERSATION MEMORY
# =====================================================
# Every answer (from any tab) is stored as a turn: {question, answer, mode, meta, standalone}.
# Older turns are folded into a rolling summary, the most recent turns are kept verbatim.
# For each new question:
#   1. a short LLM call rewrites follow-ups ("and for March?") into a standalone
#      question, which is used for retrieval / map-reduce so the right rows are found;
#   2. the history (summary + recent turns) is injected into the final prompt so the
#      model can use earlier answers and refer back to the conversation.
# The conversation is saved to CHAT_FILE so it survives page refreshes / restarts.

def _truncate(text, limit):
    text = text or ""
    return text if len(text) <= limit else text[:limit] + " …[truncated]"


def _now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _make_title(text, limit=60):
    t = " ".join((text or "").split())
    return t if len(t) <= limit else t[: limit - 1].rstrip() + "…"


def _blank_conv():
    return {"id": uuid.uuid4().hex[:12], "title": "", "created": _now(), "updated": _now(),
            "turns": [], "summary": "", "summarized_count": 0}


def _strip_turn(t):
    return {**t, "meta": {k: v for k, v in (t.get("meta") or {}).items() if k != "batch_results"}}


def _load_store():
    store = {"conversations": []}
    try:
        if os.path.exists(CHATS_FILE):
            with open(CHATS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            store["conversations"] = [c for c in data.get("conversations", []) if c.get("turns")]
        elif os.path.exists(CHAT_FILE):  # import the old single conversation once
            with open(CHAT_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            turns = data.get("chat", [])
            if turns:
                c = _blank_conv()
                c.update(turns=turns, summary=data.get("summary", ""),
                         summarized_count=data.get("summarized_count", 0),
                         title=_make_title(turns[0].get("question", "")),
                         created=turns[0].get("time", _now()), updated=turns[-1].get("time", _now()))
                store["conversations"].append(c)
    except Exception:
        pass
    return store


def _write_store():
    try:
        convs = [c for c in st.session_state["store"]["conversations"] if c["turns"]]
        tmp = CHATS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"conversations": convs}, f, ensure_ascii=False, indent=2)
        os.replace(tmp, CHATS_FILE)
    except Exception:
        pass  # never break the app because history could not be saved


def active_conv():
    cid = st.session_state.get("active_id")
    for c in st.session_state["store"]["conversations"]:
        if c["id"] == cid:
            return c
    return None


def _activate(conv):
    st.session_state["active_id"] = conv["id"]
    st.session_state["chat"] = list(conv["turns"])
    st.session_state["chat_summary"] = conv.get("summary", "")
    st.session_state["summarized_count"] = conv.get("summarized_count", 0)


def new_chat():
    """Start a fresh conversation (re-uses an empty one instead of piling them up)."""
    store = st.session_state["store"]
    for c in store["conversations"]:
        if not c["turns"]:
            _activate(c)
            return
    c = _blank_conv()
    store["conversations"].append(c)
    _activate(c)


def init_chat_state():
    if "store" in st.session_state:
        return
    st.session_state["store"] = _load_store()
    new_chat()


def switch_chat(cid):
    for c in st.session_state["store"]["conversations"]:
        if c["id"] == cid:
            _activate(c)
            st.session_state["page"] = "chat"
            return


def delete_chat(cid):
    store = st.session_state["store"]
    store["conversations"] = [c for c in store["conversations"] if c["id"] != cid]
    _write_store()
    if st.session_state.get("active_id") == cid or active_conv() is None:
        new_chat()


def delete_all_chats():
    st.session_state["store"]["conversations"] = []
    _write_store()
    new_chat()


def rename_chat(cid, title):
    title = _make_title(title)
    for c in st.session_state["store"]["conversations"]:
        if c["id"] == cid and title:
            c["title"] = title
    _write_store()


def save_chat():
    try:
        conv = active_conv()
        if conv is None:
            return
        chat = st.session_state.get("chat", [])
        conv["turns"] = [_strip_turn(t) for t in chat]
        conv["summary"] = st.session_state.get("chat_summary", "")
        conv["summarized_count"] = st.session_state.get("summarized_count", 0)
        conv["updated"] = _now()
        if not chat:
            conv["title"] = ""
        elif not conv["title"]:
            conv["title"] = _make_title(chat[0]["question"])
        _write_store()
    except Exception:
        pass


def add_turn(question, answer, mode, meta, standalone):
    st.session_state["chat"].append({
        "question": question,
        "standalone": standalone,
        "answer": answer,
        "mode": mode,
        "meta": meta,
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    st.session_state["_added_this_run"] = True
    save_chat()


def build_history_block(cfg):
    """Rolling summary of old turns + the most recent turns, within a char budget."""
    if not cfg.memory_enabled:
        return ""
    chat = st.session_state.get("chat", [])
    if not chat:
        return ""

    budget = cfg.memory_chars
    parts = []

    summary = st.session_state.get("chat_summary", "")
    if summary:
        s = "SUMMARY OF EARLIER PARTS OF THE CONVERSATION:\n" + summary[: max(500, budget // 3)]
        parts.append(s)
        budget -= len(s)

    recent = []
    real = [t for t in chat if t.get("mode") != "Assistant"]
    for t in reversed(real[-cfg.memory_turns:]):
        piece = f"User: {t['question']}\nAssistant: {_truncate(t['answer'], cfg.memory_answer_chars)}"
        if recent and len(piece) > budget:
            break
        recent.append(piece)
        budget -= len(piece)
    parts.extend(reversed(recent))
    return "\n\n".join(parts)


def contextualize_question(cfg, question, history):
    """Turn a follow-up into a standalone question (used for retrieval and map/reduce)."""
    if not (cfg.memory_enabled and cfg.rewrite_followups and history
            and assistant.looks_like_followup(question)):
        return question
    prompt = f"""Given the conversation below and the user's latest message, rewrite the latest message
as ONE standalone question that can be understood without the conversation.
Resolve pronouns and references ("it", "that sheet", "the second one", "same for March",
"compare with the previous result"). Keep every name, identifier, date and number.
If the message is already standalone, return it unchanged.
Output ONLY the rewritten question, nothing else.

CONVERSATION:
{history}

LATEST MESSAGE:
{question}

STANDALONE QUESTION:"""
    try:
        response = ask_nvidia(cfg, prompt, 300)
        text = (response.choices[0].message.content or "").strip().strip('"').strip()
        return text or question
    except Exception:
        return question


def update_memory_summary(cfg):
    """Fold turns that fall outside the recent window into the rolling summary."""
    if not cfg.memory_enabled:
        return
    chat = st.session_state.get("chat", [])
    fold_end = len(chat) - cfg.memory_turns
    done = st.session_state.get("summarized_count", 0)
    if fold_end <= done:
        return

    to_fold = chat[done:fold_end]
    old_summary = st.session_state.get("chat_summary", "")
    transcript = "\n\n".join(
        f"User: {t['question']}\nAssistant: {_truncate(t['answer'], 4000)}" for t in to_fold
    )
    prompt = f"""You maintain the long-term memory of a conversation about Excel data.
Update the summary below by merging in the new conversation turns.
Keep: what the user asked, key findings, exact numbers, identifiers, file/sheet names,
Excel row references, conclusions, and any user preferences or instructions.
Drop filler. Max ~500 words. Output only the updated summary.

CURRENT SUMMARY:
{old_summary or "(empty)"}

NEW TURNS TO MERGE:
{transcript}

UPDATED SUMMARY:"""
    try:
        response = ask_nvidia(cfg, prompt, 800)
        new_summary = (response.choices[0].message.content or "").strip()
        if new_summary:
            st.session_state["chat_summary"] = new_summary
            st.session_state["summarized_count"] = fold_end
            save_chat()
    except Exception:
        pass  # retried automatically after the next turn


def conversation_section(history, original, standalone):
    """Text block placed in final prompts: history + the current question."""
    s = ""
    if history:
        s += ("CONVERSATION SO FAR (earlier turns; use for context and to resolve references. "
              "Facts about the data must still come from the data/digests below):\n"
              f"{history}\n\n")
    s += f"CURRENT USER QUESTION:\n{original}\n"
    if standalone.strip() != original.strip():
        s += f"\n(Interpreted as the standalone question: {standalone})\n"
    return s


def conversation_markdown():
    lines = ["# Conversation\n"]
    for t in st.session_state.get("chat", []):
        lines.append(f"**You** ({t.get('mode', '')}, {t.get('time', '')}):\n\n{t['question']}\n")
        lines.append(f"**F2 Assistant:**\n\n{t['answer']}\n\n---\n")
    return "\n".join(lines)


# =====================================================
# MAP PHASE
# =====================================================

def cache_path(cfg, question, text):
    digest = hashlib.sha256(f"{cfg.model}\n{question}\n{text}".encode("utf-8")).hexdigest()
    return os.path.join(CACHE_DIR, f"{digest}.json")


def analyze_batch(cfg, question, text, n_records, index, total_batches):
    path = cache_path(cfg, question, text)
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)

    prompt = f"""
You are an expert financial and business data analyst.

USER QUESTION:
{question}

BATCH {index} of {total_batches}

EXCEL DATA:
{text}

TASK:
Analyze all supplied records relevant to the question.
Preserve exact numerical values, customer identifiers, transaction IDs,
dates, financial figures, worksheet names, Excel row numbers and filenames.
Do not invent missing values.
Do not assume this batch represents the entire dataset.
Return findings with source references. Be concise but complete.
"""
    response = ask_nvidia(cfg, prompt, cfg.map_max_tokens)
    result = {
        "batch": index,
        "records": n_records,
        "analysis": response.choices[0].message.content or "",
    }
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    os.replace(tmp, path)
    return result


def run_parallel_batches(cfg, question, batches, on_progress, on_error):
    results, pending, total = {}, list(range(1, len(batches) + 1)), len(batches)

    for pass_number, workers in enumerate((cfg.max_workers, max(1, cfg.max_workers // 2)), 1):
        if not pending:
            break
        if pass_number == 2:
            on_error(f"Retrying {len(pending)} failed batch(es) with lower concurrency...")

        still_failed = []
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futures = {
                ex.submit(analyze_batch, cfg, question, batches[i - 1][0], batches[i - 1][1], i, total): i
                for i in pending
            }
            # All Streamlit calls stay on the main thread (here).
            for fut in as_completed(futures):
                i = futures[fut]
                try:
                    results[i] = fut.result()
                    on_progress(len(results), total)
                except Exception as e:
                    still_failed.append(i)
                    on_error(f"Batch {i} failed: {e}")
        pending = sorted(still_failed)

    return [results[i] for i in sorted(results)], pending


# =====================================================
# HIERARCHICAL REDUCTION
# =====================================================

def split_text_batches(texts, max_chars):
    groups, current, size = [], [], 0
    for t in texts:
        if current and size + len(t) > max_chars:
            groups.append(current)
            current, size = [], 0
        current.append(t)
        size += len(t)
    if current:
        groups.append(current)
    return groups


def reduce_group(cfg, question, group):
    prompt = f"""
Combine these analytical summaries for the user's question.
Preserve important numerical values, identifiers, discrepancies and
source references. Do not introduce unsupported facts.

USER QUESTION:
{question}

SUMMARIES:
{chr(10).join(group)}

Return a concise, detailed synthesis.
"""
    response = ask_nvidia(cfg, prompt, cfg.reduce_max_tokens)
    return response.choices[0].message.content or ""


def hierarchical_reduce(cfg, question, summaries, on_status):
    round_number = 1
    while True:
        combined = "\n\n".join(summaries)
        if len(combined) <= cfg.max_context_chars:
            return combined

        groups = split_text_batches(summaries, cfg.max_context_chars)
        if len(groups) >= len(summaries):
            return combined

        on_status(f"Reduction round {round_number}: {len(groups)} groups")
        reduced = [None] * len(groups)

        with ThreadPoolExecutor(max_workers=cfg.max_workers) as ex:
            futures = {ex.submit(reduce_group, cfg, question, g): i for i, g in enumerate(groups)}
            for fut in as_completed(futures):
                i = futures[fut]
                try:
                    reduced[i] = fut.result()
                except Exception as e:
                    on_status(f"Reduce group {i} failed ({e}); keeping raw text.")
                    reduced[i] = "\n".join(groups[i])

        summaries = reduced
        round_number += 1


# =====================================================
# PERSISTENT KNOWLEDGE BASE ("train once, reuse forever")
# =====================================================
# The hosted NVIDIA model cannot be fine-tuned through this API, and fine-tuning
# is a poor way to store exact spreadsheet figures anyway. Instead, the full
# map/reduce analysis is run ONCE per workbook/sheet and the resulting digests
# are saved to disk. Later questions reuse those digests plus a few retrieved
# raw rows, so no full re-processing is needed.

def kb_file(source_id):
    return os.path.join(KB_DIR, hashlib.sha1(source_id.encode()).hexdigest() + ".json")


def load_kb(source_id):
    p = kb_file(source_id)
    if not os.path.exists(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def save_kb(source_id, data):
    p = kb_file(source_id)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)


def kb_status(source):
    kb = load_kb(source["source_id"])
    if not kb:
        return "Not built"
    if not kb.get("complete"):
        return "Incomplete"
    stored = {s: v["chunks"] for s, v in kb["sheets"].items()}
    if stored != source["sheet_chunks"]:
        return "Stale (data changed)"
    return "Ready"


def analyze_kb_batch(cfg, text, n_records, index, total, label):
    """Compact, cached map call used only for building the knowledge base."""
    path = cache_path(cfg, f"{KB_PROMPT_VERSION}|{cfg.map_max_tokens}", text)
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)

    prompt = f"""You are building a compact, reusable knowledge digest of Excel data.

SOURCE: {label} (part {index} of {total})

EXCEL DATA:
{text}

Write a dense bullet-point digest (max ~400 words) covering: what this data is,
its columns/fields, key entities, totals and key figures, date ranges, notable
patterns, outliers and anomalies. Keep exact numbers, identifiers and Excel row
references (ROWS a-b). Do not invent values. No preamble."""
    response = ask_nvidia(cfg, prompt, cfg.map_max_tokens)
    result = {"batch": index, "records": n_records,
              "analysis": response.choices[0].message.content or ""}
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
    os.replace(tmp, path)
    return result


def finalize_digest(kcfg, summaries):
    combined = hierarchical_reduce(kcfg, GENERIC_QUESTION, summaries, lambda m: None)
    return reduce_group(kcfg, GENERIC_QUESTION, [combined])


def run_pool(fn, jobs, workers):
    """jobs: {key: args tuple}. Returns {key: result or None on failure}."""
    out = {}
    if not jobs:
        return out
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(jobs)))) as ex:
        futs = {ex.submit(fn, *args): key for key, args in jobs.items()}
        for f in as_completed(futs):
            try:
                out[futs[f]] = f.result()
            except Exception:
                out[futs[f]] = None
    return out


def build_kb(client, cfg, sources, status, force=False):
    """Fast KB build:
    - one Qdrant scroll per workbook (grouped by sheet in memory)
    - every batch of every sheet/workbook shares ONE worker pool; retrieval of
      the next workbook overlaps with LLM calls of the previous ones
    - unchanged sheets are reused (incremental rebuild)
    - extra reduce calls are skipped when digests are already small
    - reduce stages also run in parallel
    """
    kcfg = replace(
        cfg, model=cfg.kb_model or cfg.model, max_context_chars=cfg.kb_batch_chars,
        map_max_tokens=cfg.kb_map_tokens, reduce_max_tokens=cfg.kb_map_tokens,
        max_workers=cfg.kb_workers,
    )
    get_llm(kcfg.api_key, kcfg.api_timeout)  # warm the cached client on the main thread
    ok, msg = check_api(kcfg)                # fail fast instead of erroring on every batch
    if not ok:
        raise RuntimeError(msg)
    t0 = time.time()

    plans, state, fut_meta = {}, {}, {}
    ex = ThreadPoolExecutor(max_workers=kcfg.max_workers)
    try:
        # ---- Phase 1: retrieve + submit (LLM calls start immediately) ----
        for s in sources:
            sid = s["source_id"]
            old = None if force else load_kb(sid)
            reuse, todo = {}, []
            for sheet in s["sheets"]:
                v = ((old or {}).get("sheets") or {}).get(sheet)
                if (v and old.get("model") == kcfg.model
                        and v.get("chunks") == s["sheet_chunks"].get(sheet)
                        and not v.get("failed_batches")):
                    reuse[sheet] = v
                else:
                    todo.append(sheet)
            plans[sid] = {"source": s, "reuse": reuse}

            if not todo:
                status.write(f"♻️ {s['file_name']}: all sheets unchanged, reusing existing digests.")
                continue

            conds = [models.FieldCondition(key="source_id", match=models.MatchValue(value=sid))]
            if reuse:
                conds.append(models.FieldCondition(key="sheet_name", match=models.MatchAny(any=todo)))
            slot = status.empty()
            records = scroll_all_records(
                client, cfg.scroll_page_size, models.Filter(must=conds), payload_fields=KB_FIELDS,
                on_progress=lambda n, name=s["file_name"]: slot.write(f"Retrieving {name}: {n:,} records..."))
            slot.write(f"Retrieved {len(records):,} records from {s['file_name']}"
                       + (f" ({len(reuse)} sheet(s) reused)" if reuse else ""))

            by_sheet = {}
            for p in records:
                by_sheet.setdefault((p.payload or {}).get("sheet_name") or "(unnamed)", []).append(p)

            for sheet, pts in by_sheet.items():
                batches = create_batches(pts, kcfg.max_context_chars)
                state[(sid, sheet)] = {"results": {}, "failed": [], "n": len(batches), "chunks": len(pts)}
                for i, (text, n) in enumerate(batches, 1):
                    f = ex.submit(analyze_kb_batch, kcfg, text, n, i, len(batches),
                                  f"{s['file_name']} / {sheet}")
                    fut_meta[f] = (sid, sheet, i, text, n)

        # ---- Phase 2: collect map results ----
        total = len(fut_meta)
        failed_items = []
        if total:
            bar = status.progress(0.0, text=f"Analyzing 0/{total} batches")
            done = 0
            for f in as_completed(list(fut_meta)):
                sid, sheet, i, text, n = fut_meta[f]
                try:
                    state[(sid, sheet)]["results"][i] = f.result()
                except Exception as e:
                    failed_items.append(fut_meta[f])
                    status.write(f"⚠️ {sheet} part {i} failed: {e}")
                done += 1
                bar.progress(done / total, text=f"Analyzing {done}/{total} batches")
    finally:
        ex.shutdown(wait=True)

    # One retry pass at lower concurrency.
    if failed_items:
        status.write(f"Retrying {len(failed_items)} failed batch(es)...")
        jobs = {(sid, sheet, i): (kcfg, text, n, i, state[(sid, sheet)]["n"], sheet)
                for sid, sheet, i, text, n in failed_items}
        res = run_pool(analyze_kb_batch, jobs, max(1, kcfg.max_workers // 2))
        for (sid, sheet, i), r in res.items():
            if r is None:
                state[(sid, sheet)]["failed"].append(i)
            else:
                state[(sid, sheet)]["results"][i] = r

    # ---- Phase 3: sheet digests (parallel reduce only where needed) ----
    sheet_digest, reduce_jobs = {}, {}
    for key, st_ in state.items():
        parts = [f"[Part {i}]\n{st_['results'][i]['analysis']}" for i in sorted(st_["results"])]
        if not parts:
            continue
        combined = parts[0].split("\n", 1)[1] if len(parts) == 1 else "\n\n".join(parts)
        if len(parts) == 1 or len(combined) <= KB_DIGEST_CAP:
            sheet_digest[key] = combined
        else:
            reduce_jobs[key] = (kcfg, parts)
    if reduce_jobs:
        status.write(f"Condensing {len(reduce_jobs)} large sheet(s) in parallel...")
        for key, r in run_pool(finalize_digest, reduce_jobs, kcfg.max_workers).items():
            sheet_digest[key] = r if r is not None else "\n\n".join(reduce_jobs[key][1])[:KB_DIGEST_CAP]

    # ---- Phase 4: workbook digests ----
    assembled, wb_jobs = {}, {}
    for sid, plan in plans.items():
        s = plan["source"]
        sheets_out = dict(plan["reuse"])
        for (psid, sheet), st_ in state.items():
            if psid == sid and (psid, sheet) in sheet_digest:
                sheets_out[sheet] = {"digest": sheet_digest[(psid, sheet)], "chunks": st_["chunks"],
                                     "batches": st_["n"], "failed_batches": sorted(st_["failed"])}
        if not sheets_out:
            continue
        pieces = [f"[Sheet: {n}]\n{v['digest']}" for n, v in sheets_out.items()]
        concat = "\n\n".join(pieces)
        if len(sheets_out) == 1 or len(concat) <= KB_DIGEST_CAP:
            assembled[sid] = (sheets_out, concat, True)
        else:
            assembled[sid] = (sheets_out, None, False)
            wb_jobs[sid] = (kcfg, pieces)
    if wb_jobs:
        status.write(f"Condensing {len(wb_jobs)} workbook digest(s) in parallel...")
        for sid, r in run_pool(finalize_digest, wb_jobs, kcfg.max_workers).items():
            sheets_out = assembled[sid][0]
            fallback = "\n\n".join(wb_jobs[sid][1])[:KB_DIGEST_CAP]
            assembled[sid] = (sheets_out, r if r is not None else fallback, r is None)

    # ---- Save ----
    summary = {}
    for sid, (sheets_out, wb_digest, is_concat) in assembled.items():
        s = plans[sid]["source"]
        complete = (set(sheets_out) == set(s["sheets"])
                    and not any(v.get("failed_batches") for v in sheets_out.values()))
        data = {
            "source_id": sid, "file_name": s["file_name"], "file_path": s["file_path"],
            "model": kcfg.model, "built_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "complete": complete, "wb_is_concat": is_concat,
            "workbook_digest": wb_digest, "sheets": sheets_out,
        }
        save_kb(sid, data)
        summary[sid] = data

    status.write(f"⏱️ Finished in {time.time() - t0:.1f}s ({len(fut_meta)} LLM batch calls).")
    return summary


def format_excerpts(points, budget_chars):
    parts, used, n = [], 0, 0
    for p in points:  # already ranked by relevance
        d = p.payload or {}
        piece = (f"### FILE: {d.get('file_name')} | SHEET: {d.get('sheet_name')} | "
                 f"ROWS {d.get('start_row')}-{d.get('end_row')}\n{d.get('text', '')}")
        if used + len(piece) > budget_chars:
            break
        parts.append(piece)
        used += len(piece)
        n += 1
    return "\n\n".join(parts), n


def build_quick_prompt(cfg, original, standalone, kbs, points, history):
    # History shares the context budget with digests and excerpts.
    budget = max(20_000, cfg.max_context_chars - len(history))
    wb_block = "\n\n".join(
        f"## WORKBOOK: {k['file_name']} (digest built {k['built_at']})\n{k['workbook_digest']}" for k in kbs)
    sheet_block = "\n\n".join(
        f"### {k['file_name']} / SHEET {s}\n{v['digest']}"
        for k in kbs if not k.get("wb_is_concat") for s, v in k["sheets"].items())

    digests = wb_block
    if len(wb_block) + len(sheet_block) <= budget * 0.4:
        digests = wb_block + "\n\n" + sheet_block
    digests = digests[: int(budget * 0.5)]

    excerpts, n = format_excerpts(points, max(0, budget - len(digests) - 5_000))

    prompt = f"""
You are an expert financial and business analyst.

{conversation_section(history, original, standalone)}
KNOWLEDGE DIGESTS (prepared in advance from the COMPLETE workbooks):
{digests}

RETRIEVED RAW EXCERPTS (most relevant rows, ranked by similarity):
{excerpts or "(none)"}

INSTRUCTIONS:
1. Answer using only the digests and excerpts above (plus the conversation for context).
2. Prefer the raw excerpts for exact figures; use the digests for overall context.
3. Mention Excel files, worksheets and row references where available.
4. Distinguish facts from interpretation and do not invent information.
5. If the user refers to earlier answers, use the conversation above; stay consistent
   with it unless the data shows it was wrong, and say so if so.
6. If the material is not enough to answer reliably, say so and recommend a Deep Scan.
"""
    return prompt, n


def run_quick_ask(cfg, client, question, source_ids):
    kbs = [k for k in (load_kb(s) for s in source_ids) if k]
    if not kbs:
        st.warning("No knowledge base found for the selected workbooks. Build one in the Knowledge base tab.")
        return

    with st.status("Preparing context...", expanded=False) as status:
        try:
            history = build_history_block(cfg)
            standalone = contextualize_question(cfg, question, history)
            if standalone != question:
                status.write(f"Interpreted as: {standalone}")

            points = []
            if cfg.quick_top_k > 0:
                status.write("Retrieving the most relevant raw rows...")
                points, _ = retrieve_semantic_data(client, cfg.quick_top_k * 3, standalone, source_ids)
                points = assistant.rerank(points, standalone, cfg.quick_top_k)
            prompt, n_excerpts = build_quick_prompt(cfg, question, standalone, kbs, points, history)
            status.update(label=f"Using {len(kbs)} digest(s) + {n_excerpts} raw excerpts"
                                + (" + conversation memory" if history else ""), state="complete")
        except Exception as e:
            status.update(label="Error", state="error")
            st.error(f"{type(e).__name__}: {e}")
            return

    try:
        answer = st.write_stream(stream_final(cfg, prompt, standalone))
    except Exception as e:
        st.error(f"{type(e).__name__}: {e}")
        return
    answer += assistant.with_disclaimer(question, answer, assistant.load_config())

    incomplete = [k["file_name"] for k in kbs if not k.get("complete")]
    meta = {"records": n_excerpts, "batches": 0, "failed": [], "batch_results": [],
            "note": f"Quick Ask: {len(kbs)} digest(s) + {n_excerpts} excerpts"
                    + (f". Incomplete knowledge bases: {incomplete}" if incomplete else "")}
    add_turn(question, answer, "Quick Ask", meta, standalone)
    st.caption(meta["note"])
    after_answer(cfg)


# =====================================================
# LEARNING FROM CONVERSATIONS
# =====================================================

def review_chats(cfg):
    def ask(prompt):
        return ask_nvidia(cfg, prompt, 600).choices[0].message.content or ""
    return assistant.review_conversations(st.session_state["store"]["conversations"], ask)


def after_answer(cfg):
    with st.spinner("Updating conversation memory..."):
        update_memory_summary(cfg)
    try:
        if assistant.load_config()["learning_enabled"] and assistant.count_turn():
            with st.spinner("Reviewing recent chats for things to learn..."):
                n = review_chats(cfg)
            if n:
                st.toast(f"{n} learning suggestion(s) waiting for approval on the Assistant page.")
    except Exception:
        st.toast("Automatic chat review failed; it will be tried again after the next answer.")


def _rate_up(question, answer):
    assistant.add_item("example", answer.split("\n\n---\n*")[0], question)
    st.toast("Saved as a good example.")


def _save_correction(question, key):
    if assistant.add_item("correction", st.session_state.get(key, ""), question):
        st.toast("Correction saved. It will be used for similar questions.")
    else:
        st.toast("Nothing new to save.")


def render_feedback(t, key):
    if not assistant.load_config()["learning_enabled"]:
        return
    q = t.get("standalone") or t["question"]
    c1, c2, _ = st.columns([1, 1.6, 4])
    c1.button("👍 Good", key=f"up_{key}", on_click=_rate_up, args=(q, t["answer"]))
    with c2.expander("👎 Correct it"):
        st.text_area("What should the answer have said or done?", key=f"fix_{key}")
        st.button("Save correction", key=f"fixbtn_{key}", on_click=_save_correction, args=(q, f"fix_{key}"))


def page_assistant(cfg):
    acfg = assistant.load_config()
    data = assistant.load_learning()
    t1, t2, t3, t4 = st.tabs(["👋 Greetings & identity", "✅ Do's & Don'ts", "⚖️ Legal & policies",
                              f"🎓 Learning ({len(data['pending'])} pending)"])
    lines = lambda text: [x.strip() for x in text.splitlines() if x.strip()]

    with t1:
        with st.form("identity_form"):
            name = st.text_input("Assistant name", acfg["name"])
            greetings = st.text_area("Saved greetings (one per line; {salutation} and {name} are filled in)",
                                     "\n".join(acfg["greetings"]), height=170)
            if st.form_submit_button("Save", type="primary"):
                assistant.save_config({**acfg, "name": name.strip() or acfg["name"],
                                       "greetings": lines(greetings) or acfg["greetings"]})
                st.rerun()
    with t2:
        with st.form("rules_form"):
            dos = st.text_area("Do (one per line)", "\n".join(acfg["dos"]), height=200)
            donts = st.text_area("Don't (one per line)", "\n".join(acfg["donts"]), height=220)
            if st.form_submit_button("Save rules", type="primary"):
                assistant.save_config({**acfg, "dos": lines(dos), "donts": lines(donts)})
                st.rerun()
        st.caption("These rules are sent to the model with every final answer.")
    with t3:
        st.markdown(acfg["policies"])
        with st.expander("Edit policy text and disclaimer"):
            with st.form("policy_form"):
                policies = st.text_area("Policies (Markdown)", acfg["policies"], height=380)
                disclaimer = st.text_area("Disclaimer added to lending answers", acfg["disclaimer"])
                show = st.checkbox("Add the disclaimer", acfg["show_disclaimer"])
                if st.form_submit_button("Save", type="primary"):
                    assistant.save_config({**acfg, "policies": policies, "disclaimer": disclaimer,
                                           "show_disclaimer": show})
                    st.rerun()
    with t4:
        st.caption("The hosted model is not retrained. The assistant improves by reusing feedback you save "
                   "and suggestions you approve.")
        with st.form("learn_form"):
            enabled = st.checkbox("Learn from conversations", acfg["learning_enabled"])
            every = st.number_input("Review chats automatically after this many answers (0 = manual)",
                                    0, 200, int(acfg["auto_review_every"]))
            if st.form_submit_button("Save", type="primary"):
                assistant.save_config({**acfg, "learning_enabled": enabled, "auto_review_every": int(every)})
                st.rerun()
        if st.button("Review my chats now", disabled=not (cfg.api_key and acfg["learning_enabled"])):
            try:
                with st.spinner("Reviewing..."):
                    n = review_chats(cfg)
                st.session_state["_learn_msg"] = f"{n} new suggestion(s)."
                st.rerun()
            except Exception as e:
                st.error(f"{type(e).__name__}: {e}")
        if "_learn_msg" in st.session_state:
            st.success(st.session_state.pop("_learn_msg"))

        if data["pending"]:
            st.markdown("**Waiting for your approval**")
        for i in data["pending"]:
            c1, c2, c3 = st.columns([6, 1, 1])
            c1.write(i["text"])
            c2.button("Approve", key=f"ap_{i['id']}", on_click=assistant.resolve_pending, args=(i["id"], True))
            c3.button("Reject", key=f"rj_{i['id']}", on_click=assistant.resolve_pending, args=(i["id"], False))

        st.markdown(f"**Learned items: {len(data['items'])}**")
        for i in reversed(data["items"][-50:]):
            c1, c2 = st.columns([7, 1])
            with c1.expander(f"{i['kind'].title()} · {(i['question'] or i['text'])[:80]}"):
                st.markdown(i["text"])
            c2.button("Delete", key=f"del_{i['id']}", on_click=assistant.delete_item, args=(i["id"],))
        jsonl = assistant.training_jsonl(acfg)
        st.download_button("⬇ Export training data (JSONL)", jsonl, file_name="f2_training.jsonl",
                           disabled=not jsonl)


# =====================================================
# PIPELINE
# =====================================================

def stream_final(cfg, prompt, question):
    """Generator for st.write_stream. Adds the assistant persona, rules and approved learning."""
    acfg = assistant.load_config()
    response = ask_nvidia(cfg, prompt + assistant.guidance_for(question, acfg), cfg.final_max_tokens,
                          stream=True, system=assistant.system_prompt(acfg))
    for chunk in response:
        if not chunk.choices:
            continue
        content = chunk.choices[0].delta.content
        if content:
            yield content


def prepare_final_prompt(cfg, question, records, status, original=None, history=""):
    """Runs batching + map + reduce inside an st.status container and returns
    (final_prompt, meta). `question` is the standalone question used for the map/reduce
    phases; `original` is what the user actually typed. meta carries stats and per-batch analyses."""
    original = original or question
    batches = create_batches(records, cfg.max_context_chars)
    status.write(f"Total records: **{len(records):,}** → **{len(batches)}** batch(es)")

    meta = {"records": len(records), "batches": len(batches), "failed": [], "batch_results": []}

    if len(batches) == 1:
        status.write("All data fits in a single request; skipping map/reduce.")
        prompt = f"""
You are an expert financial and business analyst.

{conversation_section(history, original, question)}
EXCEL DATA (all {len(records)} retrieved records):
{batches[0][0]}

INSTRUCTIONS:
Answer using only this data (plus the conversation for context). Preserve numerical
accuracy, mention the Excel files, worksheets and row references, identify patterns
and discrepancies, distinguish facts from interpretation, and do not invent
information. If the user refers to earlier answers, use the conversation above.
"""
        return prompt, meta

    bar = status.progress(0.0, text=f"Analyzing batches (0/{len(batches)})")

    def on_progress(done, total):
        bar.progress(done / total, text=f"Analyzing batches ({done}/{total})")

    def on_error(msg):
        status.write(f"⚠️ {msg}")

    batch_results, failed = run_parallel_batches(cfg, question, batches, on_progress, on_error)
    meta["failed"] = failed
    meta["batch_results"] = batch_results

    if not batch_results:
        return None, meta

    status.write("Combining batch results...")
    summaries = [
        f"[Batch {r['batch']} | {r['records']} records]\n{r['analysis']}" for r in batch_results
    ]
    combined = hierarchical_reduce(cfg, question, summaries, lambda m: status.write(m))

    prompt = f"""
You are an expert financial and business analyst.

{conversation_section(history, original, question)}
ANALYSIS OF THE SUCCESSFULLY PROCESSED DATA:
{combined}

PROCESSING INFORMATION:
Total retrieved records: {len(records)}
Total batches: {len(batches)}
Successfully processed batches: {len(batch_results)}
Failed batches: {failed}

INSTRUCTIONS:
1. Synthesize the findings.
2. Preserve numerical accuracy.
3. Identify patterns and discrepancies.
4. Do not invent information.
5. Mention original Excel files and worksheets.
6. Include Excel row references wherever available.
7. Distinguish facts from interpretations.
8. Explicitly disclose failed batches.
9. Do not claim every record was analyzed if processing was incomplete.
10. If the user refers to earlier answers, use the conversation above and stay consistent
    with it unless the data shows it was wrong.

Provide a structured, comprehensive answer.
"""
    return prompt, meta


def run_analysis(cfg, question, fetch_records, label, mode):
    """Shared driver for all analysis modes. fetch_records(status, standalone_question)
    returns the records; the turn is stored in the conversation memory."""
    with st.status(label, expanded=True) as status:
        try:
            history = build_history_block(cfg)
            standalone = contextualize_question(cfg, question, history)
            if standalone != question:
                status.write(f"Interpreted as: **{standalone}**")
            if history:
                status.write("Using conversation memory.")

            records = fetch_records(status, standalone)
            if not records:
                status.update(label="No records found", state="error")
                st.warning("No records available for this selection.")
                return
            status.write(f"Retrieved **{len(records):,}** records.")

            prompt, meta = prepare_final_prompt(cfg, standalone, records, status, question, history)
            if prompt is None:
                status.update(label="No batches were successfully processed", state="error")
                return
            status.update(label="Data prepared. Generating answer...", state="complete", expanded=False)
        except Exception as e:
            status.update(label="Error", state="error")
            st.error(f"{type(e).__name__}: {e}")
            return

    try:
        answer = st.write_stream(stream_final(cfg, prompt, standalone))
    except Exception as e:
        st.error(f"{type(e).__name__}: {e}")
        return
    answer += assistant.with_disclaimer(question, answer, assistant.load_config())

    add_turn(question, answer, mode, meta, standalone)
    render_meta(meta)
    after_answer(cfg)


def render_meta(meta):
    if meta.get("note"):
        st.caption(meta["note"])
        return
    c1, c2, c3 = st.columns(3)
    c1.metric("Records", f"{meta.get('records', 0):,}")
    c2.metric("Batches", meta.get("batches", 0))
    c3.metric("Failed batches", len(meta.get("failed", [])))
    if meta.get("failed"):
        st.warning(f"Batches that failed and are NOT in the answer: {meta['failed']}")
    if meta.get("batch_results"):
        with st.expander("Per-batch analyses"):
            for r in meta["batch_results"]:
                st.markdown(f"**Batch {r['batch']}** ({r['records']} records)")
                st.markdown(r["analysis"])
                st.divider()


# =====================================================
# SETTINGS (own page; saved to SETTINGS_FILE)
# =====================================================

DEFAULT_SETTINGS = {
    "api_key": "", "remember_key": False, "model": "nvidia/nemotron-3-ultra-550b-a55b",
    "memory_enabled": True, "rewrite_followups": True, "memory_turns": 6,
    "memory_chars": 12_000, "memory_answer_chars": 3_000,
    "max_workers": 8, "max_context_chars": 200_000, "map_tokens": 4096, "reduce_tokens": 4096,
    "final_tokens": 8192, "top_k": 4000, "quick_k": 100, "page_size": 2000, "timeout": 600, "retries": 5,
    "rpm": 30, "kb_model": "", "kb_workers": 8, "kb_batch": 60_000, "kb_tokens": 1200,
}


def _env_api_key():
    key = os.environ.get("NVIDIA_API_KEY", "")
    if not key:
        try:
            key = st.secrets.get("NVIDIA_API_KEY", "")
        except Exception:
            key = ""
    return (key or "").strip()


def load_settings():
    if "settings" not in st.session_state:
        d = dict(DEFAULT_SETTINGS)
        try:
            if os.path.exists(SETTINGS_FILE):
                with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                for k, default in DEFAULT_SETTINGS.items():
                    if k in saved:
                        d[k] = type(default)(saved[k])
        except Exception:
            pass
        st.session_state["settings"] = d
    return st.session_state["settings"]


def save_settings(d):
    try:
        data = dict(d)
        if not data.get("remember_key"):
            data["api_key"] = ""
        with open(SETTINGS_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    except Exception:
        pass


def make_cfg(d):
    return Settings(
        api_key=(d["api_key"].strip() or _env_api_key()), model=d["model"].strip(),
        max_workers=int(d["max_workers"]), max_context_chars=int(d["max_context_chars"]),
        map_max_tokens=int(d["map_tokens"]), reduce_max_tokens=int(d["reduce_tokens"]),
        final_max_tokens=int(d["final_tokens"]), semantic_top_k=int(d["top_k"]),
        quick_top_k=int(d["quick_k"]), rpm_limit=int(d["rpm"]), kb_model=d["kb_model"].strip(),
        kb_workers=int(d["kb_workers"]), kb_batch_chars=int(d["kb_batch"]),
        kb_map_tokens=int(d["kb_tokens"]), scroll_page_size=int(d["page_size"]),
        api_timeout=int(d["timeout"]), max_retries=int(d["retries"]),
        memory_enabled=bool(d["memory_enabled"]), memory_turns=int(d["memory_turns"]),
        memory_chars=int(d["memory_chars"]), memory_answer_chars=int(d["memory_answer_chars"]),
        rewrite_followups=bool(d["rewrite_followups"]),
    )


def page_settings(settings):
    flash = st.session_state.pop("_flash", None)
    if flash:
        getattr(st, flash[0])(flash[1])

    with st.form("settings_form"):
        t_conn, t_chat, t_perf, t_kb = st.tabs(
            ["🔑 Connection", "💬 Conversation", "⚡ Performance", "🧠 Knowledge base build"])
        s = {}
        with t_conn:
            s["api_key"] = st.text_input(
                "NVIDIA API key", value=settings["api_key"], type="password", placeholder="nvapi-…",
                help="Leave empty to use the NVIDIA_API_KEY environment variable or .streamlit/secrets.toml.")
            if not settings["api_key"].strip() and _env_api_key():
                st.caption("Using the key from the NVIDIA_API_KEY environment variable / secrets.")
            s["model"] = st.text_input("LLM model", value=settings["model"])
            s["remember_key"] = st.checkbox(
                "Remember the API key on this computer (stored in plain text in settings.json)",
                value=settings["remember_key"])
        with t_chat:
            s["memory_enabled"] = st.checkbox(
                "Remember the conversation", value=settings["memory_enabled"],
                help="Earlier questions and answers of the open chat are used as context.")
            s["rewrite_followups"] = st.checkbox(
                "Rewrite follow-ups into standalone questions", value=settings["rewrite_followups"],
                help="One small extra LLM call per question so retrieval finds the right rows for "
                     "follow-ups like 'and for March?'.")
            c1, c2, c3 = st.columns(3)
            s["memory_turns"] = c1.number_input("Recent turns kept word-for-word", 1, 50, int(settings["memory_turns"]),
                                                help="Older turns are condensed into a rolling summary.")
            s["memory_chars"] = c2.number_input("Max history chars in a prompt", 2_000, 200_000,
                                                int(settings["memory_chars"]), step=1_000)
            s["memory_answer_chars"] = c3.number_input("Max chars kept per previous answer", 500, 20_000,
                                                       int(settings["memory_answer_chars"]), step=500)
        with t_perf:
            c1, c2, c3 = st.columns(3)
            s["max_workers"] = c1.number_input("Concurrent requests", 1, 64, int(settings["max_workers"]))
            s["max_context_chars"] = c2.number_input("Max context chars / call", 10_000, 2_000_000,
                                                     int(settings["max_context_chars"]), step=10_000)
            s["timeout"] = c3.number_input("API timeout (s)", 30, 3600, int(settings["timeout"]), step=30)
            c1, c2, c3 = st.columns(3)
            s["map_tokens"] = c1.number_input("Map max tokens", 256, 32_768, int(settings["map_tokens"]), step=256)
            s["reduce_tokens"] = c2.number_input("Reduce max tokens", 256, 32_768, int(settings["reduce_tokens"]), step=256)
            s["final_tokens"] = c3.number_input("Final max tokens", 256, 65_536, int(settings["final_tokens"]), step=256)
            c1, c2, c3 = st.columns(3)
            s["top_k"] = c1.number_input("Deep-search top-K (0 = all vectors)", 0, 1_000_000, int(settings["top_k"]), step=500)
            s["quick_k"] = c2.number_input("Quick Ask raw excerpts (0 = digests only)", 0, 5000, int(settings["quick_k"]), step=25)
            s["page_size"] = c3.number_input("Qdrant scroll page size", 100, 20_000, int(settings["page_size"]), step=100)
            s["retries"] = st.number_input("Max retries", 1, 10, int(settings["retries"]))
        with t_kb:
            c1, c2 = st.columns(2)
            s["rpm"] = c1.number_input(
                "Max requests per minute (0 = unlimited)", 0, 5000, int(settings["rpm"]),
                help="Your NVIDIA plan's limit. A 429 error means this is set too high.")
            s["kb_workers"] = c2.number_input("Parallel requests", 1, 128, int(settings["kb_workers"]),
                                              help="Lower it if you see 429 / rate-limit warnings.")
            s["kb_model"] = st.text_input("Build model (blank = same as above)", value=settings["kb_model"],
                                          help="A smaller/faster model makes the one-time build much quicker.")
            c1, c2 = st.columns(2)
            s["kb_batch"] = c1.number_input("Chars per call", 10_000, 400_000, int(settings["kb_batch"]), step=10_000)
            s["kb_tokens"] = c2.number_input("Output tokens per call", 256, 8192, int(settings["kb_tokens"]), step=100)

        b1, b2, _ = st.columns([1, 1.3, 3])
        save = b1.form_submit_button("Save settings", type="primary")
        test = b2.form_submit_button("Save & test connection")

    if save or test:
        settings.update(s)
        save_settings(settings)
        if test:
            cfg = make_cfg(settings)
            if not cfg.api_key:
                st.session_state["_flash"] = ("error", "Enter an API key first.")
            else:
                with st.spinner("Testing..."):
                    ok, msg = check_api(SimpleNamespace(api_key=cfg.api_key, api_timeout=60, model=cfg.model))
                st.session_state["_flash"] = ("success" if ok else "error", msg)
        else:
            st.session_state["_flash"] = ("success", "Settings saved.")
        st.rerun()

    with st.container(border=True):
        st.markdown('<div class="section-title">Data & maintenance</div>', unsafe_allow_html=True)
        c1, c2, c3 = st.columns(3)
        if c1.button("Clear map cache", use_container_width=True):
            n = 0
            for f in os.listdir(CACHE_DIR):
                if f.endswith(".json"):
                    os.remove(os.path.join(CACHE_DIR, f))
                    n += 1
            st.success(f"Removed {n} cached batch analyses.")
        if c2.button("Refresh workbook list", use_container_width=True):
            discover_sources.clear()
            st.success("Workbook list will be reloaded.")
        with c3:
            confirm = st.checkbox("Confirm deleting all chats", key="confirm_del_chats")
            if st.button("Delete all chats", use_container_width=True, disabled=not confirm):
                delete_all_chats()
                st.session_state["confirm_del_chats"] = False
                st.success("All conversations deleted.")


# =====================================================
# UI THEME & LAYOUT  (F2 Lead Intelligence look: navy sidebar, light page, white cards)
# =====================================================

UI_CSS = """
<style>
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
:root{--navy:#0d1526;--blue:#1a5cff;--bg:#f1f4fb;--line:#e3e8f3;--ink:#0f1b33;--muted:#64748b;}
.stApp{background:var(--bg);font-family:'Inter',-apple-system,'Segoe UI',Roboto,sans-serif;color:var(--ink);}
#MainMenu,footer,[data-testid="stDeployButton"]{visibility:hidden;}
[data-testid="stHeader"]{background:transparent;}
.block-container{max-width:1380px;padding:1rem 2rem 6rem;}

/* ---------- sidebar (navigation only) ---------- */
section[data-testid="stSidebar"]{background:var(--navy);border-right:0;}
section[data-testid="stSidebar"] p,section[data-testid="stSidebar"] span,
section[data-testid="stSidebar"] label{color:#cbd5e1;}
.brand{margin:.2rem 0 .9rem .2rem;}
.brand .name{color:#fff;font-weight:700;font-size:1.05rem;line-height:1.15;}
.brand .sub{color:#7f8db0;font-size:.7rem;letter-spacing:.09em;text-transform:uppercase;}
.nav-group{color:#7f8db0;font-size:.68rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase;
  margin:1.2rem 0 .35rem .35rem;}
section[data-testid="stSidebar"] .stButton button,section[data-testid="stSidebar"] [data-testid="stButton"] button{
  width:100%;justify-content:flex-start!important;text-align:left!important;background:transparent;border:0;
  border-radius:12px;color:#cbd5e1;font-weight:500;padding:.62rem .95rem;box-shadow:none;}
section[data-testid="stSidebar"] .stButton button>div,section[data-testid="stSidebar"] [data-testid="stButton"] button>div,
section[data-testid="stSidebar"] .stButton button [data-testid="stMarkdownContainer"]{
  width:100%;display:flex;justify-content:flex-start!important;text-align:left!important;}
section[data-testid="stSidebar"] .stButton button p,section[data-testid="stSidebar"] [data-testid="stButton"] button p{
  color:inherit!important;margin:0;text-align:left!important;}
section[data-testid="stSidebar"] .stButton button:hover{background:#1a2540;color:#fff;}
section[data-testid="stSidebar"] .stButton button[kind="primary"],
section[data-testid="stSidebar"] .stButton button[data-testid="stBaseButton-primary"]{
  background:var(--blue);color:#fff;box-shadow:0 6px 16px rgba(26,92,255,.35);}
section[data-testid="stSidebar"] .stButton button[kind="primary"] p,
section[data-testid="stSidebar"] .stButton button[data-testid="stBaseButton-primary"] p{color:#fff!important;}

/* ---------- logo + top bar ---------- */
.logo{position:relative;overflow:hidden;width:44px;height:44px;border-radius:12px;background:#000;color:#fff;
  display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.05rem;flex:0 0 auto;}
.logo::after{content:"";position:absolute;inset:0;background-size:cover;background-position:center;}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff;
  border:1px solid var(--line);border-radius:18px;padding:.6rem 1.1rem;margin-bottom:1rem;
  box-shadow:0 1px 2px rgba(15,27,51,.04);}
.topbar .left,.topbar .right{display:flex;align-items:center;gap:12px;flex-wrap:wrap;}
.topbar .title{font-weight:700;color:var(--ink);}
.topbar .status{display:flex;align-items:center;gap:7px;color:var(--muted);font-size:.85rem;}
.dot{width:9px;height:9px;border-radius:50%;display:inline-block;}
.dot.ok{background:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.18);}
.dot.warn{background:#f5a524;box-shadow:0 0 0 3px rgba(245,165,36,.2);}
.pill{background:#eef3ff;color:var(--blue);border-radius:999px;padding:.28rem .8rem;font-size:.78rem;font-weight:600;}
.pill.dark{background:#111a2e;color:#fff;}

/* ---------- cards, stats, headings ---------- */
[data-testid="stVerticalBlockBorderWrapper"]{background:#fff;border:1px solid var(--line)!important;
  border-radius:22px;padding:.5rem .7rem;box-shadow:0 1px 2px rgba(15,27,51,.04);}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:1rem;}
.stat{background:#fff;border:1px solid var(--line);border-radius:16px;padding:.85rem 1.05rem;}
.stat .k{font-size:.7rem;font-weight:600;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);}
.stat .v{font-size:1.65rem;font-weight:700;color:var(--ink);line-height:1.25;}
.stat .s{font-size:.78rem;color:var(--muted);}
.page-head h1{font-size:1.45rem;font-weight:700;margin:.2rem 0 0;padding:0;color:var(--ink);}
.page-head p{color:var(--muted);margin:.1rem 0 .8rem;}
.section-title{font-weight:700;font-size:1.05rem;margin-bottom:.4rem;}
.chat-title{font-weight:700;font-size:1.15rem;padding:.35rem 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
@media (max-width:900px){.stats{grid-template-columns:repeat(2,minmax(0,1fr));}}

/* ---------- main-area widgets ---------- */
.stApp .stButton>button,.stApp .stDownloadButton>button{border-radius:999px;font-weight:600;padding:.4rem 1.1rem;}
.stApp .stButton>button[kind="primary"],.stApp .stButton>button[data-testid="stBaseButton-primary"],
.stApp .stFormSubmitButton>button[kind="primaryFormSubmit"]{background:var(--blue);border-color:var(--blue);color:#fff;}
.stApp textarea,.stApp input{border-radius:12px;}
[data-testid="stMetric"]{background:#f6f8ff;border:1px solid var(--line);border-radius:14px;padding:.7rem 1rem;}
[data-testid="stExpander"]{border-radius:14px;}

/* mode selector = pills */
[data-testid="stRadio"] [role="radiogroup"]{gap:.45rem;flex-wrap:wrap;}
[data-testid="stRadio"] label[data-baseweb="radio"]{background:#f3f6fd;border:1px solid var(--line);
  border-radius:999px;padding:.28rem .95rem;margin:0;cursor:pointer;}
[data-testid="stRadio"] label[data-baseweb="radio"]>div:first-child{display:none;}
[data-testid="stRadio"] label[data-baseweb="radio"]:has(input:checked){background:var(--blue);border-color:var(--blue);}
[data-testid="stRadio"] label[data-baseweb="radio"]:has(input:checked) p{color:#fff;}

/* chat */
[data-testid="stChatMessage"]{background:transparent;border:0;padding:.45rem 0;}
[data-testid="stChatMessage"]:has([data-testid="stChatMessageAvatarUser"]),
[data-testid="stChatMessage"]:has([data-testid="chatAvatarIcon-user"]){background:#eaf0ff;border-radius:18px;padding:.7rem 1rem;}
[data-testid="stChatInput"]{border-radius:26px;border:1px solid var(--line);background:#fff;
  box-shadow:0 4px 18px rgba(15,27,51,.08);}
[data-testid="stBottom"]>div,[data-testid="stBottomBlockContainer"]{background:var(--bg);}
@media (min-width:1100px){[data-testid="stBottomBlockContainer"]{padding-right:calc(2rem + 24%);}}
.empty{text-align:center;padding:3.2rem 1rem 1.4rem;}
.empty h2{font-size:1.6rem;font-weight:700;margin:0 0 .3rem;}
.empty p{color:var(--muted);margin:0 0 1.2rem;}

/* history panel (right) */
[data-testid="stColumn"]:has(.hist-marker),[data-testid="column"]:has(.hist-marker){
  position:sticky;top:1rem;align-self:flex-start;max-height:calc(100vh - 8rem);overflow-y:auto;}
.hist-title{font-weight:700;font-size:1.02rem;margin-bottom:.5rem;}
.hist-group{color:var(--muted);font-size:.68rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;margin:.9rem 0 .25rem .2rem;}
.hist-item.active{background:#eaf0ff;color:var(--blue);font-weight:600;border-radius:10px;padding:.5rem .7rem;
  font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
[data-testid="stColumn"]:has(.hist-marker) .stButton button,[data-testid="column"]:has(.hist-marker) .stButton button{
  width:100%;justify-content:flex-start;text-align:left;background:transparent;border:0;border-radius:10px;
  font-weight:500;font-size:.9rem;padding:.45rem .7rem;box-shadow:none;color:var(--ink);}
[data-testid="stColumn"]:has(.hist-marker) .stButton button:hover,[data-testid="column"]:has(.hist-marker) .stButton button:hover{background:#f1f4fb;}
[data-testid="stColumn"]:has(.hist-marker) .stButton button[kind="primary"],
[data-testid="stColumn"]:has(.hist-marker) .stButton button[data-testid="stBaseButton-primary"]{
  background:var(--blue);color:#fff;justify-content:center;border-radius:999px;font-weight:600;}
[data-testid="stColumn"]:has(.hist-marker) .stButton button[kind="primary"] p,
[data-testid="stColumn"]:has(.hist-marker) .stButton button[data-testid="stBaseButton-primary"] p{color:#fff;}
</style>
"""

# (group, [(page id, icon, label), ...])
PAGES = [
    ("Workspace", [("chat", "💬", "Chat"), ("kb", "🧠", "Knowledge Base")]),
    ("System", [("assistant", "🤖", "Assistant"), ("settings", "⚙️", "Settings")]),
]
PAGE_INFO = {
    "kb":       ("Knowledge Base", "Analyze each workbook once and reuse the digest for fast answers."),
    "assistant": ("Assistant", "Greetings, rules, policies and learning."),
    "settings": ("Settings", "API key, model, conversation memory and performance options."),
}
MODES = [("quick", "⚡ Quick Ask"), ("search", "🔎 Deep Search"), ("book", "📘 Workbook"), ("sheet", "📄 Worksheet")]
MODE_HELP = {
    "quick":  "Fast answers from the saved knowledge base plus the most relevant raw rows.",
    "search": "Semantic search across every indexed row, then a full analysis.",
    "book":   "Reads every record of one workbook (slower, most thorough).",
    "sheet":  "Reads every record of one worksheet (slower, most thorough).",
}
SUGGESTIONS = [
    "What can you do?",
    "Compare lender eligibility for professional loans",
    "Which lenders suit a doctor with 5 years of practice?",
]

LOGO_URL = "https://s3.ap-south-1.amazonaws.com/assets.ynos.in/startup-logos/YNOS471125.jpg"
LOGO_NAMES = ["f2_logo.png", "f2_logo.jpg", "f2_logo.jpeg", "f2_logo.webp", "logo.png", "logo.jpg"]


def _logo_css():
    """Local logo file (next to this script) if present, else the F2 Fintech logo URL.
    If neither loads, the 'F2' text underneath stays visible."""
    src = LOGO_URL
    here = os.path.dirname(os.path.abspath(__file__))
    for name in LOGO_NAMES:
        for folder in (here, os.getcwd()):
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                ext = name.rsplit(".", 1)[-1].lower()
                mime = {"jpg": "jpeg", "jpeg": "jpeg", "png": "png", "webp": "webp"}[ext]
                with open(path, "rb") as f:
                    src = f"data:image/{mime};base64," + base64.b64encode(f.read()).decode()
                return f'<style>.logo::after{{background-image:url("{src}");}}</style>'
    return f'<style>.logo::after{{background-image:url("{src}");}}</style>'


def _go(page_id):
    st.session_state["page"] = page_id


def _new_chat_clicked():
    new_chat()
    st.session_state["page"] = "chat"


def render_nav():
    st.sidebar.markdown(
        '<div class="brand"><div class="name">F2 Lender Assistant</div>'
        '<div class="sub">Lender recommendation</div></div>', unsafe_allow_html=True)
    st.sidebar.button("＋  New chat", key="nav_new", use_container_width=True, on_click=_new_chat_clicked)
    current = st.session_state.get("page", "chat")
    for group, items in PAGES:
        st.sidebar.markdown(f'<div class="nav-group">{html.escape(group)}</div>', unsafe_allow_html=True)
        for pid, icon, label in items:
            st.sidebar.button(f"{icon}  {label}", key=f"nav_{pid}", use_container_width=True,
                              type="primary" if current == pid else "secondary",
                              on_click=_go, args=(pid,))


def render_topbar(cfg, ok, total_vectors):
    dot = "ok" if ok else "warn"
    if ok:
        text = "Connected" + (f" · ~{total_vectors:,} vectors" if total_vectors is not None else "")
    else:
        text = "Setup needed"
    memory = "Memory on" if cfg.memory_enabled else "Memory off"
    model = html.escape(cfg.model or "no model")
    st.markdown(
        f'<div class="topbar"><div class="left"><div class="logo">F2</div><span class="title">F2 Lender Assistant</span>'
        f'<span class="status"><i class="dot {dot}"></i>{text}</span></div>'
        f'<div class="right"><span class="pill">🧠 {memory}</span><span class="pill dark">{model}</span></div></div>',
        unsafe_allow_html=True)


def render_stats(n_workbooks, n_ready, total_vectors, n_chats):
    vec = f"{total_vectors:,}" if total_vectors is not None else "—"
    cards = [
        ("Workbooks", f"{n_workbooks:,}", "indexed in Qdrant"),
        ("Knowledge bases", f"{n_ready:,}", f"of {n_workbooks:,} built"),
        ("Vectors", vec, "approximate count"),
        ("Chats", f"{n_chats:,}", "saved conversations"),
    ]
    st.markdown(
        '<div class="stats">' + "".join(
            f'<div class="stat"><div class="k">{k}</div><div class="v">{v}</div><div class="s">{s}</div></div>'
            for k, v, s in cards) + '</div>', unsafe_allow_html=True)


def render_page_head(page):
    title, sub = PAGE_INFO[page]
    st.markdown(f'<div class="page-head"><h1>{html.escape(title)}</h1><p>{html.escape(sub)}</p></div>',
                unsafe_allow_html=True)


# =====================================================
# CHAT PAGE
# =====================================================

def _regenerate_last():
    chat = st.session_state.get("chat", [])
    if not chat:
        return
    last = chat.pop()
    st.session_state["_pending"] = {"question": last["question"], "scope": last.get("scope")}
    save_chat()


def _suggest(text):
    st.session_state["_pending"] = {"question": text, "scope": None}


def _rename_clicked(cid):
    rename_chat(cid, st.session_state.get(f"rn_{cid}", ""))


def _group_label(ts):
    try:
        days = (datetime.date.today() - datetime.datetime.strptime(ts[:10], "%Y-%m-%d").date()).days
    except Exception:
        return "Earlier"
    if days <= 0:
        return "Today"
    if days == 1:
        return "Yesterday"
    return "Previous 7 days" if days <= 7 else "Earlier"


def render_history_panel():
    st.markdown('<div class="hist-marker"></div><div class="hist-title">Chats</div>', unsafe_allow_html=True)
    st.button("＋ New chat", key="new_chat_panel", type="primary", use_container_width=True, on_click=new_chat)
    q = st.text_input("Search chats", placeholder="Search chats", label_visibility="collapsed", key="hist_q").strip().lower()

    active = st.session_state.get("active_id")
    convs = [c for c in st.session_state["store"]["conversations"] if c["turns"]]
    if q:
        convs = [c for c in convs if q in c["title"].lower() or any(q in t["question"].lower() for t in c["turns"])]
    convs.sort(key=lambda c: c.get("updated", ""), reverse=True)

    if not convs:
        st.caption("No saved chats yet." if not q else "No chats match your search.")
        return
    last_group = None
    for c in convs:
        group = _group_label(c.get("updated", ""))
        if group != last_group:
            st.markdown(f'<div class="hist-group">{group}</div>', unsafe_allow_html=True)
            last_group = group
        title = c["title"] or "Untitled chat"
        c1, c2 = st.columns([7, 1.3])
        if c["id"] == active:
            c1.markdown(f'<div class="hist-item active">{html.escape(title)}</div>', unsafe_allow_html=True)
        else:
            short = title if len(title) <= 32 else title[:31] + "…"
            c1.button(short, key=f"hc_{c['id']}", use_container_width=True, help=title,
                      on_click=switch_chat, args=(c["id"],))
        c2.button("✕", key=f"hd_{c['id']}", help="Delete this chat", on_click=delete_chat, args=(c["id"],))


def render_chat_header():
    conv = active_conv()
    cid = conv["id"] if conv else "x"
    title = (conv["title"] if conv and conv["title"] else "New chat")
    turns = st.session_state.get("chat", [])
    h1, h2, h3, h4 = st.columns([5, 1.25, 1.15, 1.15])
    h1.markdown(f'<div class="chat-title">{html.escape(title)}</div>', unsafe_allow_html=True)
    h2.button("↻ Retry", key="retry_btn", use_container_width=True, disabled=not turns,
              help="Answer the last question again", on_click=_regenerate_last)
    h3.download_button("⬇ Export", conversation_markdown(), file_name=f"chat-{cid}.md",
                       use_container_width=True, disabled=not turns)
    if hasattr(st, "popover") and turns:
        with h4.popover("✎ Rename", use_container_width=True):
            st.text_input("Chat title", value=title, key=f"rn_{cid}")
            st.button("Save", key=f"rn_save_{cid}", type="primary", on_click=_rename_clicked, args=(cid,))


def render_scope(sources, ready, client=None):
    """Mode pills + what the question should run against. Selections are remembered
    while you move between pages."""
    P = st.session_state.setdefault("_scope", {})
    ids = [m for m, _ in MODES]
    labels = [l for _, l in MODES]
    cur = P.get("mode", "quick")
    choice = st.radio("Mode", labels, index=ids.index(cur) if cur in ids else 0,
                      horizontal=True, label_visibility="collapsed")
    mode = ids[labels.index(choice)]
    P["mode"] = mode
    scope = {"mode": mode, "sources": [], "source": None, "sheet": None}
    st.caption(MODE_HELP[mode])

    names = {s["source_id"]: s["file_name"] for s in sources}
    if mode == "quick" and client is not None:
        with st.expander("➕ Add raw files (stored permanently)"):
            render_uploader(client, "quick")
    if mode == "quick":
        ready_names = {s["source_id"]: s["file_name"] for s in ready}
        if not ready_names:
            st.info("No knowledge base yet. Build one in **Knowledge Base**, or use Deep Search / Workbook / Worksheet.")
        else:
            default = [i for i in P["quick"] if i in ready_names] if "quick" in P else list(ready_names)
            chosen = st.multiselect("Workbooks", list(ready_names), default=default,
                                    format_func=lambda i: ready_names[i], label_visibility="collapsed",
                                    placeholder="Choose workbooks")
            P["quick"] = chosen
            scope["sources"] = chosen
    elif mode in ("book", "sheet") and sources:
        keys = [s["source_id"] for s in sources]
        pk = "book" if mode == "book" else "sheet_src"
        idx = keys.index(P[pk]) if P.get(pk) in keys else 0
        c1, c2 = st.columns(2) if mode == "sheet" else (st.container(), None)
        with c1:
            pick = st.selectbox("Workbook", range(len(keys)), index=idx, label_visibility="collapsed",
                                format_func=lambda i: f"{names[keys[i]]}  ({sources[i]['chunks']:,} chunks)")
        P[pk] = keys[pick]
        scope["source"] = keys[pick]
        if mode == "sheet":
            sheets = sources[pick]["sheets"]
            if sheets:
                sidx = sheets.index(P["sheet_name"]) if P.get("sheet_name") in sheets else 0
                with c2:
                    sheet = st.selectbox("Worksheet", sheets, index=sidx, label_visibility="collapsed")
                P["sheet_name"] = sheet
                scope["sheet"] = sheet
            else:
                c2.warning("No worksheets found for this workbook.")
    return scope


def render_thread(turns):
    cid = st.session_state.get("active_id")
    for n, t in enumerate(turns):
        with st.chat_message("user"):
            st.markdown(t["question"])
            if t.get("standalone") and t["standalone"].strip() != t["question"].strip():
                st.caption(f"Interpreted as: {t['standalone']}")
        with st.chat_message("assistant"):
            st.markdown(t["answer"])
            meta = t.get("meta") or {}
            st.caption(f"{t.get('mode', '')} · {t.get('time', '')}"
                       + (f" · {meta['note']}" if meta.get("note") else ""))
            if meta.get("batches"):
                with st.expander("Analysis details"):
                    render_meta(meta)
            if t.get("mode") != "Assistant":
                render_feedback(t, f"{cid}_{n}")


def render_empty_state():
    st.markdown('<div class="empty"><h2>How can I help you today?</h2>'
                '<p>Say hi, or ask about lender policies and your workbooks.</p></div>',
                unsafe_allow_html=True)
    cols = st.columns(len(SUGGESTIONS))
    for col, text in zip(cols, SUGGESTIONS):
        col.button(text, key=f"sg_{text[:12]}", use_container_width=True, on_click=_suggest, args=(text,))


def run_chat_turn(cfg, client, sources, question, scope, problem=None):
    reply = assistant.instant_reply(question, assistant.load_config())
    if reply:  # greetings and help: no model call, works even before setup
        st.markdown(reply)
        shown = assistant.mask_pii(question) if assistant.contains_secret(question) else question
        add_turn(shown, reply, "Assistant", {}, shown)
        return
    if problem:
        getattr(st, problem[0])(problem[1])
        return
    attached = [i for i in scope.get("files") or [] if i in load_uploads()]
    if attached:
        def fetch_files(status, standalone):
            return scroll_all_records(client, cfg.scroll_page_size, models.Filter(must=[
                models.FieldCondition(key="source_id", match=models.MatchAny(any=attached))]))
        run_analysis(cfg, question, fetch_files, "Reading attached files...", "Attached files")
        return
    mode = scope["mode"]
    by_id = {s["source_id"]: s for s in sources}
    if mode == "quick":
        chosen = [i for i in scope.get("sources", []) if i in by_id]
        if not chosen:
            st.warning("Select at least one workbook that has a knowledge base (build it in Knowledge Base).")
            return
        run_quick_ask(cfg, client, question, chosen)
    elif mode == "search":
        def fetch(status, standalone):
            status.write("Embedding question and searching Qdrant...")
            pts, total = retrieve_semantic_data(client, cfg.semantic_top_k, standalone)
            status.write(f"Searched {total:,} vectors.")
            return pts
        run_analysis(cfg, question, fetch, "Searching and analyzing...", "Deep search")
    else:
        src = by_id.get(scope.get("source"))
        sheet = scope.get("sheet")
        if not src or (mode == "sheet" and not sheet):
            st.warning("Pick a workbook" + (" and a worksheet" if mode == "sheet" else "") + " above the chat.")
            return

        def progress_cb(status):
            slot = status.empty()
            return lambda n: slot.write(f"Retrieved {n:,} records...")

        run_analysis(
            cfg, question,
            lambda status, standalone: retrieve_complete_records(
                client, cfg, src["source_id"], sheet if mode == "sheet" else None, progress_cb(status)),
            "Retrieving worksheet and analyzing..." if mode == "sheet" else "Retrieving workbook and analyzing...",
            "Deep scan: worksheet" if mode == "sheet" else "Deep scan: workbook",
        )


def page_chat(cfg, client, sources, ready, problem=None):
    left, right = st.columns([3.4, 1.1], gap="medium")
    with right:
        with st.container(border=True):
            render_history_panel()
    with left:
        with st.container(border=True):
            render_chat_header()
            scope = render_scope(sources, ready, client)
            if client is not None:
                scope["files"] = render_chat_files(client)
        thread = st.container(border=True)

    # top-level call => the input stays pinned to the bottom of the page
    value = st.chat_input("Message F2 Lender Assistant…", accept_file="multiple", file_type=FILE_TYPES) \
        if client is not None else st.chat_input("Message F2 Lender Assistant…")
    pending = st.session_state.pop("_pending", None)
    prompt, files = value, []
    if value is not None and not isinstance(value, str):
        prompt, files = value.text, value.files
    new_ids = []
    if files:
        new_ids = attach_to_chat(client, files, (prompt or "").strip())
        if not new_ids:
            for m in st.session_state.pop("_upload_msgs", ([], []))[1]:
                st.error(m)
            if prompt:
                st.info(f"Your message was not sent because the file could not be read: {prompt}")
            prompt = ""
        elif not (prompt or "").strip():
            st.rerun()
    if prompt and prompt.strip():
        if assistant.contains_secret(prompt):
            prompt = assistant.mask_pii(prompt)  # never store or send the secret itself
            st.toast("A password, OTP or PIN was hidden from your message.")
        pending = {"question": prompt.strip(), "scope": None}
        if new_ids:
            pending["scope"] = {**scope, "files": new_ids}
            pending["attached"] = new_ids

    turns = st.session_state["chat"]
    with thread:
        if not turns and not pending:
            render_empty_state()
        render_thread(turns)
        if pending:
            sc = pending.get("scope") or scope
            with st.chat_message("user"):
                st.markdown(pending["question"])
            st.session_state["_added_this_run"] = False
            with st.chat_message("assistant"):
                run_chat_turn(cfg, client, sources, pending["question"], sc, problem)
            if st.session_state.get("_added_this_run"):
                st.session_state["chat"][-1]["scope"] = sc
                if pending.get("attached"):
                    last = st.session_state["chat"][-1]
                    last["meta"] = {**(last.get("meta") or {}), "files": pending["attached"]}
                save_chat()
                st.rerun()


# =====================================================
# KNOWLEDGE BASE PAGE
# =====================================================

def page_kb(cfg, client, sources):
    st.markdown("Run the full analysis **once** per workbook. Digests are saved in "
                f"`{KB_DIR}` and reused by Quick Ask, so later questions don't reprocess everything.")
    show_upload_messages()
    st.markdown("**Add raw files** (Excel, CSV, PDF, Word, text or photos)")
    render_uploader(client, "kb")
    index = load_uploads()
    if index:
        with st.expander(f"Stored files ({len(index)})"):
            for sid, info in index.items():
                c1, c2, c3 = st.columns([6, 1.4, 1.2])
                c1.markdown(f"**{html.escape(info['name'])}**  \nAdded {info['added']}")
                if os.path.exists(info["path"]):
                    with open(info["path"], "rb") as f:
                        c2.download_button("Download", f.read(), file_name=info["name"], key=f"dl_{sid}")
                c3.button("Delete", key=f"rm_{sid}", on_click=delete_upload, args=(client, sid))
    st.divider()
    if not sources:
        st.warning("No records yet. Add a file above.")
        return
    rows = []
    for n, s in enumerate(sources, 1):
        kb = load_kb(s["source_id"])
        rows.append({"#": n, "Workbook": s["file_name"], "Chunks": s["chunks"],
                     "Status": kb_status(s), "Built at": kb["built_at"] if kb else "—"})
    st.dataframe(rows, use_container_width=True, hide_index=True)

    labels = {s["source_id"]: s["file_name"] for s in sources}
    targets = st.multiselect("Workbooks to build / rebuild", list(labels),
                             format_func=lambda i: labels[i], key="kb_targets")
    force = st.checkbox("Force full rebuild (ignore existing digests)")
    c1, c2, c3 = st.columns(3)
    build_sel = c1.button("Build selected", type="primary")
    build_missing = c2.button("Build all not ready")
    delete_sel = c3.button("Delete selected")

    st.markdown("**Build the first N workbooks** (in the order of the table above)")
    n1, n2, n3 = st.columns([1, 2, 1])
    first_n = n1.number_input("N", 1, len(sources), min(5, len(sources)), key="kb_first_n")
    skip_ready = n2.checkbox("Skip workbooks that are already ready", value=True, key="kb_skip_ready")
    build_first = n3.button("Build first N")

    by_id = {s["source_id"]: s for s in sources}
    if delete_sel:
        for sid in targets:
            p = kb_file(sid)
            if os.path.exists(p):
                os.remove(p)
        st.rerun()

    to_build = []
    if build_sel:
        to_build = [by_id[i] for i in targets]
    elif build_missing:
        to_build = [s for s in sources if kb_status(s) != "Ready"]
    elif build_first:
        to_build = sources[: int(first_n)]
        if skip_ready and not force:
            to_build = [s for s in to_build if kb_status(s) != "Ready"]
        if not to_build:
            st.info(f"The first {int(first_n)} workbook(s) are already ready.")

    if to_build:
        with st.status(f"Building knowledge for {len(to_build)} workbook(s)...", expanded=True) as status:
            try:
                summary = build_kb(client, cfg, to_build, status, force=force)
                for s in to_build:
                    data = summary.get(s["source_id"])
                    if data is None:
                        status.write(f"⚠️ {s['file_name']}: nothing could be built.")
                    elif not data["complete"]:
                        status.write(f"⚠️ {s['file_name']}: incomplete (some batches failed). "
                                     "Click build again; finished work is reused.")
                    else:
                        status.write(f"✅ {s['file_name']} ready.")
                status.update(label="Knowledge base build finished", state="complete")
            except Exception as e:
                status.update(label="Error", state="error")
                st.error(f"{type(e).__name__}: {e}")

    view = st.selectbox("Inspect a digest", [None] + list(labels),
                        format_func=lambda i: "—" if i is None else labels[i])
    if view:
        kb = load_kb(view)
        if kb:
            st.markdown(f"**Workbook digest** (model `{kb['model']}`, built {kb['built_at']})")
            st.markdown(kb["workbook_digest"])
            for sheet, v in kb["sheets"].items():
                with st.expander(f"Sheet: {sheet} ({v['chunks']} chunks)"):
                    st.markdown(v["digest"])


# =====================================================
# MAIN
# =====================================================

def main():
    st.session_state.setdefault("page", "chat")
    init_chat_state()
    st.markdown(UI_CSS + _logo_css(), unsafe_allow_html=True)

    settings = load_settings()
    cfg = make_cfg(settings)
    render_nav()

    # ---- connection checks (shown in the top bar) ----
    client, problem = None, None
    if not cfg.api_key:
        problem = ("info", "Add your NVIDIA API key in **Settings** (or set the NVIDIA_API_KEY environment variable).")
    elif not os.path.isdir(VECTOR_DIRECTORY):
        problem = ("error", f"Vector directory not found: {VECTOR_DIRECTORY}")
    else:
        client = get_qdrant(VECTOR_DIRECTORY)
        if not client.collection_exists(COLLECTION_NAME):
            problem = ("error", f"Collection '{COLLECTION_NAME}' does not exist in {VECTOR_DIRECTORY}.")

    total_vectors = None
    if not problem:
        try:
            total_vectors = get_total_vectors(client)
        except Exception:
            pass

    render_topbar(cfg, problem is None, total_vectors)

    page = st.session_state["page"]
    if page == "settings":
        render_page_head("settings")
        page_settings(settings)
        return

    if page == "assistant":
        render_page_head("assistant")
        page_assistant(cfg)
        return

    if problem:
        getattr(st, problem[0])(problem[1])
        st.button("Open Settings", type="primary", on_click=_go, args=("settings",))
        if page == "chat":
            page_chat(cfg, None, [], [], problem)
        st.stop()

    sources = discover_sources(client, cfg.scroll_page_size)
    ready = [s for s in sources if load_kb(s["source_id"])]

    if page == "kb":
        render_page_head("kb")
        n_chats = len([c for c in st.session_state["store"]["conversations"] if c["turns"]])
        render_stats(len(sources), len(ready), total_vectors, n_chats)
        with st.container(border=True):
            page_kb(cfg, client, sources)
    else:
        page_chat(cfg, client, sources, ready)


if __name__ == "__main__":
    main()
