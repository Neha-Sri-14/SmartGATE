from pathlib import Path

import chromadb
from langchain_chroma import Chroma
from langchain_huggingface import HuggingFaceEmbeddings

from ingest import load_and_chunk_documents


PROJECT_DIR = Path(__file__).resolve().parent
CHROMA_PATH = PROJECT_DIR / "chroma_db_subjects"
COLLECTION_NAME = "gate_cse_subject_material"
STAGING_COLLECTION_NAME = "gate_cse_subject_material_staging"
BACKUP_COLLECTION_NAME = "gate_cse_subject_material_previous"
LEGACY_CHROMA_PATH = PROJECT_DIR / "chroma_db"
LEGACY_COLLECTION_NAME = "langchain"


def collection_exists(client, name):
    return name in {collection.name for collection in client.list_collections()}


def generate_vector_db():
    print("Step 1: Loading and chunking subject notes and PYQs...")
    chunks = load_and_chunk_documents(data_path=PROJECT_DIR / "gate_notes")
    if not chunks:
        print("Aborting: No text chunks available to embed.")
        return

    print("\nStep 2: Loading the local embedding model...")
    embeddings_model = HuggingFaceEmbeddings(
        model_name="sentence-transformers/all-MiniLM-L6-v2",
        model_kwargs={"device": "cpu"},
        encode_kwargs={"normalize_embeddings": False},
    )

    print("\nStep 3: Building a fresh index without removing the current one...")
    client = chromadb.PersistentClient(path=str(CHROMA_PATH))
    if collection_exists(client, STAGING_COLLECTION_NAME):
        client.delete_collection(name=STAGING_COLLECTION_NAME)

    try:
        Chroma.from_documents(
            documents=chunks,
            embedding=embeddings_model,
            persist_directory=str(CHROMA_PATH),
            collection_name=STAGING_COLLECTION_NAME,
        )
        staged_collection = client.get_collection(name=STAGING_COLLECTION_NAME)
        if staged_collection.count() != len(chunks):
            raise RuntimeError(
                f"Index verification failed: expected {len(chunks)} chunks, "
                f"found {staged_collection.count()}."
            )
    except Exception:
        if collection_exists(client, STAGING_COLLECTION_NAME):
            client.delete_collection(name=STAGING_COLLECTION_NAME)
        raise

    if collection_exists(client, BACKUP_COLLECTION_NAME):
        client.delete_collection(name=BACKUP_COLLECTION_NAME)
    had_previous_index = collection_exists(client, COLLECTION_NAME)
    if had_previous_index:
        client.get_collection(name=COLLECTION_NAME).modify(name=BACKUP_COLLECTION_NAME)

    try:
        client.get_collection(name=STAGING_COLLECTION_NAME).modify(name=COLLECTION_NAME)
    except Exception:
        if had_previous_index and not collection_exists(client, COLLECTION_NAME):
            client.get_collection(name=BACKUP_COLLECTION_NAME).modify(name=COLLECTION_NAME)
        raise

    if had_previous_index:
        client.delete_collection(name=BACKUP_COLLECTION_NAME)

    if LEGACY_CHROMA_PATH.exists():
        legacy_client = chromadb.PersistentClient(path=str(LEGACY_CHROMA_PATH))
        if collection_exists(legacy_client, LEGACY_COLLECTION_NAME):
            legacy_client.delete_collection(name=LEGACY_COLLECTION_NAME)
            print("Removed obsolete chunks from the previous chroma_db index.")

    print(f"\nSuccess! Subject-aware vector database saved to '{CHROMA_PATH}'.")
    print(f"Total embedded chunks stored: {len(chunks)}")
    print("The previous chunks were replaced after the new index passed verification.")
    print("Re-run this script after adding or changing notes or PYQs.")


if __name__ == "__main__":
    generate_vector_db()
