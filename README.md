# GATE CSE Study Assistant

The local web app answers questions using a selected subject's notes, can explain
concepts in more detail than the notes, and generates practice mock tests.

## Run the app

1. Create a virtual environment and install the dependencies:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```

2. Get an API key from the [Groq Console](https://console.groq.com/keys), copy `.env.example`
   to `.env`, and set your `GROQ_API_KEY` once in that local file.
3. Optionally change `GROQ_MODEL`; the default is `llama-3.3-70b-versatile`.
4. Build the local index with `.\.venv\Scripts\python.exe create_db.py`.
5. Start the app with `.\.venv\Scripts\python.exe app.py`.
6. Open `http://127.0.0.1:8000/`.

The Groq key is read from `.env` by the backend and is never requested or stored by
the browser UI. `.env` is ignored by Git; do not paste API keys into source files.
Do not use `streamlit run app.py`; start the Starlette app with the command above so
the UI and API are both served from port 8000.

The first index build downloads the local sentence-transformer embedding model.
The subject-aware index is stored in `chroma_db_subjects`.

## Deploy on Render

1. Push the project to a GitHub repository. Include `gate_notes` so Render can
   build the subject index during deployment; do not commit `.env` or API keys.
2. In Render, choose **New → Blueprint**, connect the repository, and let Render
   use the included `render.yaml`.
3. Enter a newly generated Groq API key when prompted for `GROQ_API_KEY`.
   `GROQ_MODEL` is set in the blueprint and can be changed in the Render
   environment settings.
4. Choose an instance with enough memory for PyTorch and the sentence-transformer
   model. The first build downloads the model and creates the ChromaDB index from
   `gate_notes`, so it may take several minutes.
5. Open the Render service URL after deployment completes.

The Render service serves the frontend and API together. Render supplies the
server port through `PORT`; the app binds to that port. If any PDFs contain
scanned pages that need OCR, the build environment must also have Tesseract
installed or the index build will fail.

## Add notes and PYQs

PDFs directly inside `gate_notes` are classified by their filenames. For additional
materials, subject folders are recommended:

```text
gate_notes/
  Algorithms/
    notes/
      Algorithms - Notes.pdf
      Algorithms - Sanchit Sir Notes.pdf
    pyqs/
      01_Algorithms.pdf
  Database Management Systems/
    notes/
      Database Management Systems - Notes.pdf
    pyqs/
      dbms-2024.pdf
  Operating Systems/
    notes/
      Operating Systems - Notes.pdf
    pyqs/
      os-2023.pdf
```

Folders or PDF filenames containing `PYQ`, `PYQs`, `previous year question`, or
`past year question` are tagged as PYQs.

After adding or changing PDFs, rerun `python create_db.py` to rebuild the
subject-aware index. The rebuild verifies a fresh collection before replacing
the previous subject index, so a failed build does not first erase the working
index. The obsolete collection from the original `chroma_db` index is removed
after a successful rebuild.

Scanned PDFs with no selectable text are OCR-processed locally with Tesseract.
Install the English Tesseract OCR engine on the machine that builds the index.
If it is not on `PATH`, set `TESSERACT_CMD` to the full path of `tesseract.exe`.
Readable PDF pages continue to use their embedded text without OCR.

In the app, select the subject and whether to search notes, PYQs, or both. Answers
default to detailed explanations; choose **Explain like I'm five** or include
“explain me like I'm five” in a question for a simpler explanation. Mock tests are
AI-generated practice questions based on the selected indexed material. The mock
test generator uses Groq structured JSON output to enforce four options (A-D) and
generates a complete test in one model call, with validation and limited retries.
Generated questions are not represented as authentic past-year questions.
