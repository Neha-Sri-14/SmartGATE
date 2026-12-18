import os
import re
import shutil
import subprocess
from io import BytesIO
from pathlib import Path

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter


MAX_OCR_IMAGE_SIDE = 1800
TESSERACT_TIMEOUT_SECONDS = 120
OCR_TEXT_THRESHOLD = 100


SUBJECT_ALIASES = {
    "Algorithms": ("algorithm",),
    "Programming and Data Structures": ("c&ds", "c ds", "data structure", "programming"),
    "Compiler Design": ("compiler design", "compiler", "cd"),
    "Computer Networks": ("computer network", "cn"),
    "Computer Organization and Architecture": ("computer organization", "coa", "architecture"),
    "Database Management Systems": ("database management", "dbms", "database"),
    "Digital Logic": ("digital logic",),
    "Discrete Mathematics": ("discrete math",),
    "Engineering Mathematics": ("engineering maths", "engineering math", "maths hand"),
    "Operating Systems": ("operating system", "os"),
    "Theory of Computation": ("theory of computation", "toc"),
    "Natural Language Processing": ("natural language processing", "nlp"),
}

NON_SUBJECT_DIRECTORIES = {"notes", "pyq", "pyqs", "previous year questions"}


def _normalized_name(value):
    return re.sub(r"[^a-z0-9]+", " ", value.casefold()).strip()


def infer_subject(pdf_path, data_path="gate_notes"):
    """Infer a subject from a subject folder or a PDF's filename."""
    pdf_path = Path(pdf_path)
    root = Path(data_path)
    try:
        relative = pdf_path.relative_to(root)
    except ValueError:
        relative = pdf_path

    # A subject directory is the most reliable source for nested notes/PYQs.
    for part in relative.parts[:-1]:
        if _normalized_name(part) not in NON_SUBJECT_DIRECTORIES:
            return _canonical_subject(part)

    stem = re.sub(r"\([^)]*\)", " ", pdf_path.stem)
    stem = re.sub(r"\b(pyq|pyqs|previous year questions?|past year questions?)\b", " ", stem, flags=re.I)
    stem = re.sub(r"^\s*\d+[\s._-]*", "", stem)
    normalized = _normalized_name(stem)
    for subject, aliases in SUBJECT_ALIASES.items():
        for alias in aliases:
            normalized_alias = _normalized_name(alias)
            if normalized == normalized_alias or normalized.startswith(normalized_alias + " "):
                return subject
    return _canonical_subject(stem)


def _canonical_subject(value):
    normalized = _normalized_name(value)
    for subject, aliases in SUBJECT_ALIASES.items():
        if normalized == _normalized_name(subject) or any(
            normalized == _normalized_name(alias) for alias in aliases
        ):
            return subject
    return re.sub(r"\s+", " ", value.replace("_", " ").replace("-", " ")).strip().title()


def _content_type(pdf_path):
    searchable = _normalized_name(" ".join(Path(pdf_path).parts))
    if re.search(r"\b(pyq|pyqs|previous year questions?|past year questions?)\b", searchable):
        return "pyq"
    return "notes"


def discover_subjects(data_path="gate_notes"):
    """Return the subjects represented by PDFs under the notes directory."""
    root = Path(data_path)
    subjects = {
        infer_subject(pdf_path, root)
        for pdf_path in root.rglob("*.pdf")
    } if root.exists() else set()
    return sorted(subjects)


def _find_tesseract():
    configured_path = os.getenv("TESSERACT_CMD")
    if configured_path:
        executable = Path(configured_path)
        if executable.is_file():
            return str(executable)
        raise FileNotFoundError(
            f"TESSERACT_CMD points to a missing file: {configured_path}"
        )

    executable = shutil.which("tesseract")
    if executable:
        return executable

    user_install = (
        Path.home()
        / "AppData"
        / "Local"
        / "Programs"
        / "Tesseract-OCR"
        / "tesseract.exe"
    )
    if user_install.is_file():
        return str(user_install)

    raise FileNotFoundError(
        "Tesseract OCR is required for scanned PDF pages. Install Tesseract OCR "
        "or set TESSERACT_CMD to the full path of tesseract.exe."
    )


def _ocr_page_images(page, tesseract_path):
    from PIL import Image

    text_parts = []
    for image_file in page.images:
        image = image_file.image.convert("RGB")
        image.thumbnail(
            (MAX_OCR_IMAGE_SIDE, MAX_OCR_IMAGE_SIDE),
            Image.Resampling.LANCZOS,
        )
        image_bytes = BytesIO()
        image.save(image_bytes, format="JPEG", quality=90)
        result = subprocess.run(
            [
                tesseract_path,
                "stdin",
                "stdout",
                "--psm",
                "6",
                "-l",
                "eng",
            ],
            input=image_bytes.getvalue(),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
            timeout=TESSERACT_TIMEOUT_SECONDS,
        )
        page_text = result.stdout.decode("utf-8", errors="replace").strip()
        if page_text:
            text_parts.append(page_text)
    return "\n".join(text_parts)


def _remove_repeated_watermarks(text):
    """Remove the recurring publisher watermark found in scanned math notes."""
    text = re.sub(r"wiki\s+engineering|www\.raghul\.org", " ", text, flags=re.I)
    return re.sub(r"\s+", " ", text).strip()


def load_and_chunk_documents(data_path="gate_notes"):
    """Load PDFs and attach subject and material-type metadata to each page."""
    root = Path(data_path).resolve()
    print(f"Scanning '{root}' for PDF notes and PYQs...")
    from pypdf import PdfReader

    documents = []
    tesseract_path = None
    ocr_page_count = 0
    unreadable_page_count = 0
    for pdf_path in sorted(root.rglob("*.pdf")):
        subject = infer_subject(pdf_path, root)
        content_type = _content_type(pdf_path)
        try:
            reader = PdfReader(str(pdf_path))
            pages = reader.pages
        except Exception as error:
            if "cryptography" in str(error).lower():
                raise RuntimeError(
                    f"Cannot read encrypted PDF '{pdf_path}'. Install project dependencies "
                    "in the active Python environment with `python -m pip install -r requirements.txt`."
                ) from error
            raise

        for page_number, page in enumerate(pages, start=1):
            raw_text = page.extract_text() or ""
            has_known_watermark = bool(
                re.search(r"wiki\s+engineering|www\.raghul\.org", raw_text, flags=re.I)
            )
            text = raw_text
            text = _remove_repeated_watermarks(text)
            needs_ocr = page.images and (
                not text or (has_known_watermark and len(text) < OCR_TEXT_THRESHOLD)
            )
            if needs_ocr:
                if tesseract_path is None:
                    tesseract_path = _find_tesseract()
                    print("Scanned pages found; using Tesseract OCR.")
                ocr_text = _remove_repeated_watermarks(
                    _ocr_page_images(page, tesseract_path)
                )
                if len(ocr_text) > len(text):
                    text = ocr_text
                if ocr_text:
                    ocr_page_count += 1
            if text.strip():
                documents.append(
                    Document(
                        page_content=text,
                        metadata={
                            "source": str(pdf_path),
                            "page": page_number,
                            "subject": subject,
                            "content_type": content_type,
                        },
                    )
                )
            else:
                unreadable_page_count += 1

    if not documents:
        print(f"No readable PDF pages found in {root}. Add PDFs and run ingestion again.")
        return []

    print(
        f"Successfully loaded {len(documents)} pages, including "
        f"{ocr_page_count} OCR-extracted pages."
    )
    if unreadable_page_count:
        print(f"Skipped {unreadable_page_count} pages without extractable text or images.")
    text_splitter = RecursiveCharacterTextSplitter(
        chunk_size=1000,
        chunk_overlap=200,
        length_function=len,
        separators=["\n\n", "\n", " ", ""],
    )
    chunks = text_splitter.split_documents(documents)
    print(f"Created {len(chunks)} individual text chunks ready for vectorization.")
    return chunks


if __name__ == "__main__":
    if not os.path.exists("gate_notes"):
        os.makedirs("gate_notes")
        print("Created 'gate_notes' folder. Add subject PDFs and run this again.")
    else:
        document_chunks = load_and_chunk_documents()
        if document_chunks:
            print("\n--- Sample Chunk ---")
            print(document_chunks[0].page_content)
            print(f"\nMetadata: {document_chunks[0].metadata}")
