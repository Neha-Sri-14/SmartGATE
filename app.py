import ast
import json
import os
import re
import socket
import threading
import uuid
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from langchain_chroma import Chroma
from langchain_core.prompts import ChatPromptTemplate
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_groq import ChatGroq
from pydantic import BaseModel, ConfigDict
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from ingest import _content_type, discover_subjects, infer_subject


load_dotenv()

PROJECT_DIR = Path(__file__).resolve().parent
NOTES_PATH = PROJECT_DIR / "gate_notes"
CHROMA_PATH = PROJECT_DIR / "chroma_db_subjects"
COLLECTION_NAME = "gate_cse_subject_material"
FRONTEND_DIR = PROJECT_DIR / "frontend"

# Map frontend shorthand subject labels to canonical ChromaDB subject metadata
UI_SUBJECT_MAP = {
    "DSA": ["Algorithms", "Programming and Data Structures"],
    "Data Structures & Algorithms": ["Algorithms", "Programming and Data Structures"],
    "DBMS": "Database Management Systems",
    "Database Management Systems": "Database Management Systems",
    "COA": "Computer Organization and Architecture",
    "Computer Organization": "Computer Organization and Architecture",
    "TOC": "Theory of Computation",
    "Theory of Computation": "Theory of Computation",
    "Operating Systems": "Operating Systems",
    "Computer Networks": "Computer Networks",
    "Compiler Design": "Compiler Design",
    "Digital Logic": "Digital Logic",
    "Engineering Mathematics": ["Engineering Mathematics", "Discrete Mathematics"],
    "Discrete Mathematics": "Discrete Mathematics",
}

_RUNTIME_STATE = {
    "api_key": os.getenv("GROQ_API_KEY", "").strip(),
    "model": os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip()
    or "llama-3.3-70b-versatile",
    "vector_db": None,
    "llm_cache": {},
}


class MockTestOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    A: str
    B: str
    C: str
    D: str


class MockTestQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str
    options: MockTestOptions
    answer: Literal["A", "B", "C", "D"]
    explanation: str


class MockTestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    questions: list[MockTestQuestion]


def load_vector_db():
    if _RUNTIME_STATE["vector_db"] is None:
        embeddings_model = HuggingFaceEmbeddings(
            model_name="sentence-transformers/all-MiniLM-L6-v2",
            model_kwargs={"device": "cpu"},
            encode_kwargs={"normalize_embeddings": False},
        )
        _RUNTIME_STATE["vector_db"] = Chroma(
            collection_name=COLLECTION_NAME,
            persist_directory=str(CHROMA_PATH),
            embedding_function=embeddings_model,
        )
    return _RUNTIME_STATE["vector_db"]


def resolve_chat_model():
    """Return the single model configured for the local Groq backend."""
    configured_model = (
        os.getenv("GROQ_MODEL", _RUNTIME_STATE["model"]).strip()
        or "llama-3.3-70b-versatile"
    )
    _RUNTIME_STATE["model"] = configured_model
    return configured_model


def load_llm(api_key, model_name, max_tokens=2048):
    cache_key = (api_key, model_name, max_tokens)
    if cache_key not in _RUNTIME_STATE["llm_cache"]:
        _RUNTIME_STATE["llm_cache"][cache_key] = ChatGroq(
            model=model_name,
            temperature=0.2,
            max_tokens=max_tokens,
            api_key=api_key,
        )
    return _RUNTIME_STATE["llm_cache"][cache_key]


def get_metadata_filter(selected_subject, selected_scope):
    if selected_scope == "Notes only":
        return {
            "$and": [
                {"subject": selected_subject},
                {"content_type": "notes"},
            ]
        }
    elif selected_scope == "PYQs only":
        return {
            "$and": [
                {"subject": selected_subject},
                {"content_type": "pyq"},
            ]
        }
    return {"subject": selected_subject}


def resolve_metadata_filter(selected_subject, selected_scope):
    """Resolve UI subject names (including 'DSA', 'COA', 'All Subjects') into Chroma filter dicts."""
    if not selected_subject or selected_subject == "All Subjects":
        if selected_scope == "Notes only":
            return {"content_type": "notes"}
        elif selected_scope == "PYQs only":
            return {"content_type": "pyq"}
        return None

    mapped = UI_SUBJECT_MAP.get(selected_subject, selected_subject)
    if isinstance(mapped, list):
        subject_clause = {"subject": {"$in": mapped}}
        if selected_scope == "Notes only":
            return {"$and": [subject_clause, {"content_type": "notes"}]}
        elif selected_scope == "PYQs only":
            return {"$and": [subject_clause, {"content_type": "pyq"}]}
        return subject_clause

    return get_metadata_filter(mapped, selected_scope)


def format_sources(documents):
    sources = set()
    for document in documents:
        name = Path(document.metadata.get("source", "Unknown")).name
        page = document.metadata.get("page")
        sources.add(f"{name}, p. {page}" if page else name)
    return ", ".join(sorted(sources))


def _extract_json_object(response_text):
    cleaned = (response_text or "").strip()
    if not cleaned:
        raise ValueError("The model returned an empty response.")

    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.I)
    cleaned = re.sub(r"\s*```$", "", cleaned, flags=re.I)
    cleaned = cleaned.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'")

    # Use a JSON decoder instead of a non-greedy regex: nested option objects
    # contain braces too, so regex often truncates the response at "options".
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", cleaned):
        try:
            candidate, _end = decoder.raw_decode(cleaned[match.start():])
        except json.JSONDecodeError:
            continue
        if isinstance(candidate, dict) and "questions" in candidate:
            return json.dumps(candidate)

    # Some providers return JSON with single quoted keys/values. Keep the full
    # object for the literal_eval fallback below.
    candidate_start = cleaned.find("{")
    candidate_end = cleaned.rfind("}")
    if candidate_start >= 0 and candidate_end > candidate_start:
        return cleaned[candidate_start:candidate_end + 1]

    return cleaned


def _normalize_choice_key(value):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip().upper().replace(".", "")
        return value if value in {"A", "B", "C", "D"} else value
    return value


def _is_duplicate_question(candidate, existing_questions, threshold=0.82):
    """Reject repeated or near-identical quiz questions."""
    normalize = lambda value: set(re.findall(r"[a-z0-9]+", value.casefold()))
    candidate_words = normalize(candidate)
    if not candidate_words:
        return False
    for item in existing_questions:
        existing_words = normalize(item["question"])
        union = candidate_words | existing_words
        if union and len(candidate_words & existing_words) / len(union) >= threshold:
            return True
    return False


def _load_json_candidate(snippet):
    for loader in (json.loads, ast.literal_eval):
        try:
            return loader(snippet)
        except (TypeError, ValueError, SyntaxError):
            continue

    fallback = snippet.replace("'", '"')
    try:
        return json.loads(fallback)
    except (TypeError, ValueError):
        raise ValueError("The model returned malformed JSON.")


def parse_mock_test(response_text, expected_count):
    cleaned = _extract_json_object(response_text)
    try:
        parsed = _load_json_candidate(cleaned)
    except ValueError as exc:
        raise ValueError(f"The model returned malformed JSON: {exc}") from exc

    questions = parsed.get("questions") if isinstance(parsed, dict) else None
    if not isinstance(questions, list) or len(questions) != expected_count:
        raise ValueError(f"The model did not return exactly {expected_count} questions.")

    for number, question in enumerate(questions, start=1):
        if not isinstance(question, dict):
            raise ValueError(f"Question {number} has an invalid format.")

        options = question.get("options")
        if not isinstance(options, dict):
            raise ValueError(f"Question {number} is missing a valid options dictionary.")

        normalized_options = {}
        invalid_option_key = False
        for key, value in options.items():
            normalized_key = _normalize_choice_key(key)
            if normalized_key in {"A", "B", "C", "D"}:
                normalized_options[normalized_key] = str(value)
            else:
                invalid_option_key = True

        answer = _normalize_choice_key(question.get("answer"))
        explanation = question.get("explanation")

        if (
            not isinstance(question.get("question"), str)
            or not question["question"].strip()
            or invalid_option_key
            or len(options) != 4
            or set(normalized_options) != {"A", "B", "C", "D"}
            or not all(normalized_options[key].strip() for key in ("A", "B", "C", "D"))
            or len({value.strip().casefold() for value in normalized_options.values()}) != 4
            or answer not in normalized_options
            or not isinstance(explanation, str)
            or not explanation.strip()
        ):
            raise ValueError(
                f"Question {number} is missing a question, four options, answer, or explanation."
            )

        question["options"] = normalized_options
        question["answer"] = answer
    return questions


def run_rag_chat(user_input, subject="Operating Systems", material_scope="Notes + PYQs", answer_style="Detailed", api_key=None):
    """Execute the RAG retrieval and Groq generation pipeline."""
    active_key = (api_key or _RUNTIME_STATE["api_key"] or os.getenv("GROQ_API_KEY", "")).strip()
    if not active_key:
        raise ValueError(
            "Groq API key is not configured. Add GROQ_API_KEY to the project .env file and restart the app."
        )

    active_model = resolve_chat_model()
    vector_db = load_vector_db()
    llm = load_llm(active_key, active_model)

    simple_explanation = answer_style == "Explain like I'm five" or bool(
        re.search(
            r"\b(?:eli5|explain(?:\s+me)?(?:\s+it)?\s+like\s+(?:i'?m|i am)\s+five)\b",
            user_input,
            flags=re.I,
        )
    )
    detail_instruction = (
        "Explain this for a beginner using simple, intuitive words, a relatable real-world analogy, "
        "and clear step-by-step reasoning. Avoid heavy technical jargon while maintaining scientific correctness."
        if simple_explanation
        else (
            "Provide a comprehensive, high-yield GATE-level response with crystal-clear definitions, "
            "detailed reasoning, formal equations or complexities where applicable, comparative analysis "
            "(using a markdown table when comparing concepts or algorithms), and a step-by-step example."
            if answer_style == "Detailed"
            else "Provide a concise, high-yield revision summary. Focus directly on core definitions, essential formulas, key comparisons, and high-probability GATE exam takeaways."
        )
    )

    prompt = ChatPromptTemplate.from_template(
        """You are SmartGATE AI, an expert, patient, and highly structured tutor for GATE Computer Science & Information Technology (CS/IT).
Your goal is to provide clear, exam-oriented, rigorous, and student-friendly explanations.

### Grounding & Pedagogical Voice:
- Ground your core explanation in the retrieved study material from the student's indexed notes and PYQs.
- If the retrieved material is brief, enrich the answer with authoritative, accurate GATE CSE syllabus knowledge so the student gets a complete, thorough conceptual understanding.
- Synthesize all information seamlessly in a natural pedagogical voice. Never use robotic labels like "Key points from study material" or "Additional explanation:".

### Formatting & Presentation Standards (CRITICAL FOR UI):
1. **Markdown Headings**: Always structure your explanation using clear Markdown headings (`### ` with relevant emojis), for example:
   - `### 📌 Concept Overview` (Crisp definition, core intuition, and significance in GATE)
   - `### ⚙️ How It Works & Key Properties` (Detailed conditions, formulas, steps, or rules)
   - `### 📊 Comparison Table` (Whenever comparing two or more algorithms, paradigms, or protocols)
   - `### 📖 Step-by-Step Example` (A clear numerical, state-trace, or illustrative walkthrough)
   - `### 💡 GATE Exam Tips & Common Traps` (Frequent pitfalls, time-complexity tricks, PYQ patterns)
2. **Tables (MANDATORY WHEN COMPARING CONCEPTS)**:
   - When comparing two or more concepts (e.g., Greedy vs DP, TCP vs UDP, 3NF vs BCNF, Paging vs Segmentation, Dijkstra vs Bellman-Ford):
     ALWAYS provide a clean, complete GitHub Flavored Markdown table.
   - Leave a blank line BEFORE and AFTER the table.
   - Use standard markdown table syntax with alignment colons:
     `| Parameter / Aspect | Option A | Option B |`
     `| :--- | :--- | :--- |`
     `| **Aspect 1** | Details for A | Details for B |`
3. **Typography & Highlighting**:
   - Bold key terms and properties using `**term**`.
   - Enclose algorithm names, data structures, variables, protocol flags, and complexities in inline code backticks, e.g., `O(n log n)`, `O(V + E)`, `TCP_FIN`, `BCNF`.
   - For mathematical equations, write them cleanly on their own line.
4. **Pedagogical Quality**:
   - Directly answer the student's question right away in the first paragraph.
   - Keep answers easy to read, well-spaced, structured, and pleasant to study.

Answer style: {style}

Retrieved context from student notes:
{context}

Student Question: {input}

Answer:"""
    )

    metadata_filter = resolve_metadata_filter(subject, material_scope)
    search_kwargs = {"k": 5}
    if metadata_filter is not None:
        search_kwargs["filter"] = metadata_filter

    retriever = vector_db.as_retriever(search_kwargs=search_kwargs)
    from langchain_classic.chains import create_retrieval_chain
    from langchain_classic.chains.combine_documents.stuff import create_stuff_documents_chain

    document_chain = create_stuff_documents_chain(llm, prompt)
    retrieval_chain = create_retrieval_chain(retriever, document_chain)

    response = retrieval_chain.invoke({"input": user_input, "style": detail_instruction})
    context_docs = response.get("context") or []
    if not context_docs and subject != "General Aptitude":
        raise LookupError(
            "No indexed material was found for this subject and source selection. "
            "Add PDFs under gate_notes and run `python create_db.py`."
        )

    answer = response.get("answer", "")
    citations = format_sources(context_docs) if context_docs else ""
    return {
        "answer": answer,
        "sources": citations,
        "subject": subject,
        "model": active_model,
    }

def run_mock_test_generation(subject="Operating Systems", material_scope="Notes + PYQs", question_count=5, api_key=None):
    """Generate a GATE CSE practice mock test grounded in ChromaDB material."""
    if question_count not in (5, 10):
        raise ValueError("Question count must be 5 or 10.")

    active_key = (api_key or _RUNTIME_STATE["api_key"] or os.getenv("GROQ_API_KEY", "")).strip()
    if not active_key:
        raise ValueError(
            "Groq API key is not configured. Add GROQ_API_KEY to the project .env file and restart the app."
        )

    active_model = resolve_chat_model()
    vector_db = load_vector_db()
    llm = load_llm(active_key, active_model, max_tokens=4096)
    structured_llm = llm.with_structured_output(
        MockTestResponse,
        method="json_schema",
        strict=True,
    )

    metadata_filter = resolve_metadata_filter(subject, material_scope)
    documents = vector_db.similarity_search(
        f"Important {subject} concepts, definitions, algorithms, formulas, properties, and GATE exam problems",
        k=10,
        filter=metadata_filter,
    )
    if not documents:
        raise LookupError(
            "No indexed material was found for this subject and source selection. "
            "Add PDFs under gate_notes and run `python create_db.py`."
        )

    context_parts = []
    context_char_limit = 10000
    used_chars = 0
    for doc in documents:
        source = Path(doc.metadata.get("source", "Unknown")).name
        page = doc.metadata.get("page", "?")
        remaining = context_char_limit - used_chars
        if remaining <= 0:
            break
        page_text = doc.page_content[:remaining]
        context_part = f"[Source: {source}, page {page}]\n{page_text}"
        context_parts.append(context_part)
        used_chars += len(context_part)
    context = "\n\n".join(context_parts)
    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                "You are an expert GATE CSE question setter. Create original, accurate "
                "questions grounded in the supplied study material. Every question must "
                "have exactly four distinct options labeled A, B, C, and D, exactly one "
                "correct answer, and a clear explanation. Vary the concepts tested. "
                "Never claim a generated question is an authentic past-year question.",
            ),
            (
                "human",
                "Create exactly {question_count} multiple-choice questions for the "
                "subject {subject}. Make them GATE-level and use only concepts supported "
                "by the material. Do not copy sentences from it. Avoid repeated questions "
                "or testing the same concept twice. Each correct answer must be supported "
                "by the provided context. Return only the fields in the required schema.\n\n"
                "Material:\n{context}",
            ),
        ]
    )

    questions = None
    for attempt in range(3):
        try:
            result = structured_llm.invoke(
                prompt.format_messages(
                    subject=subject,
                    question_count=question_count,
                    context=context,
                )
            )
            questions = parse_mock_test(
                json.dumps(result.model_dump()),
                question_count,
            )
            if any(
                _is_duplicate_question(question["question"], questions[:index])
                for index, question in enumerate(questions)
            ):
                raise ValueError("Groq repeated a question; generate distinct concepts.")
            break
        except ValueError as error:
            if attempt == 2:
                raise ValueError(
                    f"Groq could not produce {question_count} valid, distinct questions "
                    f"after 3 attempts: {error}"
                ) from error
        except Exception as error:
            error_text = str(error).lower()
            if any(
                marker in error_text
                for marker in (
                    "json_validate_failed",
                    "json schema",
                    "structured output",
                    "validation error",
                )
            ):
                if attempt == 2:
                    raise ValueError(
                        f"Groq could not produce {question_count} valid questions after 3 attempts. "
                        "Try generating a shorter test or retry."
                    ) from error
                continue
            raise

    return {
        "id": uuid.uuid4().hex,
        "questions": questions or [],
        "sources": format_sources(documents),
    }


# ==================== FASTAPI / STARLETTE REST ENDPOINTS ====================

async def homepage_endpoint(_request: Request):
    index_file = FRONTEND_DIR / "index.html"
    return FileResponse(
        str(index_file),
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


async def status_endpoint(_request: Request):
    active_key = (_RUNTIME_STATE["api_key"] or os.getenv("GROQ_API_KEY", "")).strip()
    subjects = discover_subjects(NOTES_PATH)
    return JSONResponse(
        {
            "status": "ok",
            "has_api_key": bool(active_key),
            "provider": "Groq",
            "selected_model": _RUNTIME_STATE["model"],
            "subjects": subjects,
        }
    )


async def chat_endpoint(request: Request):
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON request."}, status_code=400)

    user_input = (body.get("message") or body.get("question") or body.get("input") or "").strip()
    if not user_input:
        return JSONResponse({"error": "Please enter a non-empty question."}, status_code=400)

    subject = body.get("subject") or "Operating Systems"
    material_scope = body.get("material_scope") or "Notes + PYQs"
    answer_style = body.get("answer_style") or "Detailed"
    try:
        result = run_rag_chat(
            user_input=user_input,
            subject=subject,
            material_scope=material_scope,
            answer_style=answer_style,
        )
        return JSONResponse(result)
    except ValueError as error:
        return JSONResponse({"error": str(error)}, status_code=400)
    except LookupError as error:
        return JSONResponse({"error": str(error)}, status_code=404)
    except Exception as error:
        err_text = str(error)
        if "authentication" in err_text.lower() or "401" in err_text:
            msg = "Groq rejected the API key. Check GROQ_API_KEY in the project .env file."
        elif "model_not_found" in err_text.lower() or "404" in err_text:
            msg = f"Groq does not recognize model '{_RUNTIME_STATE['model']}'. Check GROQ_MODEL in the project .env file."
        elif "Please reduce the length" in err_text:
            msg = "The request exceeded this model's context limit. Select a model with a larger context window."
        else:
            msg = f"Groq request failed: {error}"
        return JSONResponse({"error": msg}, status_code=500)


async def mock_test_endpoint(request: Request):
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"error": "Invalid JSON request."}, status_code=400)

    subject = body.get("subject") or "Operating Systems"
    material_scope = body.get("material_scope") or "Notes + PYQs"
    try:
        count = int(body.get("count", 5))
    except (TypeError, ValueError):
        return JSONResponse({"error": "Question count must be 5 or 10."}, status_code=400)
    if count not in (5, 10):
        return JSONResponse({"error": "Question count must be 5 or 10."}, status_code=400)

    active_key = (_RUNTIME_STATE["api_key"] or os.getenv("GROQ_API_KEY", "")).strip()
    if not active_key:
        return JSONResponse(
            {"error": "Groq API key is not configured. Add GROQ_API_KEY to the project .env file and restart the app."},
            status_code=503,
        )
    try:
        result = run_mock_test_generation(
            subject=subject,
            material_scope=material_scope,
            question_count=count,
        )
        return JSONResponse(result)
    except ValueError as error:
        if str(error).startswith("Groq could not produce"):
            return JSONResponse({"error": str(error)}, status_code=502)
        return JSONResponse({"error": str(error)}, status_code=400)
    except LookupError as error:
        return JSONResponse({"error": str(error)}, status_code=404)
    except Exception as error:
        error_text = str(error)
        if "authentication" in error_text.lower() or "401" in error_text:
            message = "Groq rejected the API key. Check GROQ_API_KEY in the project .env file."
        elif "json_validate_failed" in error_text.lower() or "structured output" in error_text.lower():
            message = "Groq could not format the mock test. Please retry; the quiz schema is validated before display."
        elif "model_not_found" in error_text.lower() or "404" in error_text:
            message = f"Groq does not recognize model '{_RUNTIME_STATE['model']}'. Check GROQ_MODEL in the project .env file."
        elif "rate_limit" in error_text.lower() or "429" in error_text:
            message = "Groq rate limit reached. Wait a little and try again."
        else:
            message = "Could not generate the mock test. Check the Groq connection and retry."
        print(f"Mock-test generation failed for {subject}: {error_text}")
        return JSONResponse({"error": message}, status_code=502)


async def materials_endpoint(_request: Request):
    items = []
    if NOTES_PATH.exists():
        for pdf_path in sorted(NOTES_PATH.rglob("*.pdf")):
            rel = pdf_path.relative_to(NOTES_PATH).as_posix()
            items.append(
                {
                    "filename": pdf_path.name,
                    "subject": infer_subject(pdf_path, NOTES_PATH),
                    "content_type": _content_type(pdf_path),
                    "url": f"/api/pdf/{rel}",
                }
            )
    return JSONResponse({"materials": items})


async def pdf_serve_endpoint(request: Request):
    rel_path = request.path_params.get("path", "")
    target = (NOTES_PATH / rel_path).resolve()
    if not str(target).startswith(str(NOTES_PATH.resolve())) or not target.is_file():
        return JSONResponse({"error": "PDF file not found."}, status_code=404)
    return FileResponse(str(target), media_type="application/pdf")


api = Starlette(
    routes=[
        Route("/", homepage_endpoint, methods=["GET"]),
        Route("/chat", chat_endpoint, methods=["POST"]),
        Route("/api/chat", chat_endpoint, methods=["POST"]),
        Route("/api/status", status_endpoint, methods=["GET"]),
        Route("/api/mock-test", mock_test_endpoint, methods=["POST"]),
        Route("/api/materials", materials_endpoint, methods=["GET"]),
        Route("/api/pdf/{path:path}", pdf_serve_endpoint, methods=["GET"]),
        Mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static"),
    ],
    middleware=[
        Middleware(
            CORSMiddleware,
            allow_origins=["*"],
            allow_methods=["GET", "POST", "OPTIONS"],
            allow_headers=["*"],
        )
    ],
)


def _is_port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex((host, port)) == 0


def ensure_background_api_server(port: int = 8000):
    """Ensure the local /chat API server is running on 127.0.0.1:8000 when launched via Streamlit."""
    if _is_port_in_use(port):
        return
    import uvicorn

    def _run():
        uvicorn.run(api, host="127.0.0.1", port=port, log_level="warning")

    thread = threading.Thread(target=_run, daemon=True)
    thread.start()


def build_embedded_frontend_html(api_base_url: str = "http://127.0.0.1:8000") -> str:
    """Build a self-contained HTML bundle of the SmartGATE frontend for Streamlit embedding."""
    html_text = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
    css_text = (FRONTEND_DIR / "styles.css").read_text(encoding="utf-8")
    js_text = (FRONTEND_DIR / "app.js").read_text(encoding="utf-8")

    html_text = re.sub(
        r'<link rel="stylesheet" href="/static/styles\.css(?:\?[^"]*)?"\s*/?>',
        lambda _m: f"<style>\n{css_text}\n</style>",
        html_text,
    )
    html_text = re.sub(
        r'<script src="/static/app\.js(?:\?[^"]*)?"></script>',
        lambda _m: f'<script>window.SMARTGATE_API_BASE = "{api_base_url}";\n{js_text}\n</script>',
        html_text,
    )
    return html_text


def run_streamlit_app():
    import streamlit as st
    import streamlit.components.v1 as components

    st.set_page_config(
        page_title="SmartGATE — AI-Powered CSE Preparation Assistant",
        page_icon="🎓",
        layout="wide",
        initial_sidebar_state="collapsed",
    )

    ensure_background_api_server(port=8000)

    # Full-bleed layout so the SmartGATE Frontend fills the entire browser viewport
    st.markdown(
        """
        <style>
          #MainMenu, header[data-testid="stHeader"], footer { display: none !important; }
          .block-container {
            padding: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
          }
          section[data-testid="stSidebar"] { display: none !important; }
          iframe {
            border: none !important;
            width: 100vw !important;
            height: 100vh !important;
            display: block !important;
          }
        </style>
        """,
        unsafe_allow_html=True,
    )

    embedded_html = build_embedded_frontend_html(api_base_url="http://127.0.0.1:8000")
    components.html(embedded_html, height=960, scrolling=True)


def _is_running_in_streamlit() -> bool:
    import sys

    if "streamlit" not in sys.modules:
        return False
    try:
        from streamlit.runtime.scriptrunner import get_script_run_ctx

        return get_script_run_ctx() is not None
    except Exception:
        return False


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8000"))
    host = os.environ.get("HOST", "127.0.0.1")
    print("Starting SmartGATE Web App & API Server")
    print(f"Listening on http://{host}:{port}")
    uvicorn.run(api, host=host, port=port)
