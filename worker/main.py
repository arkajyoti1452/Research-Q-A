import os, re, hashlib, time
from concurrent.futures import ThreadPoolExecutor
from typing import Any
import fitz
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel
from supabase import create_client
from google import genai
from google.genai import types

app = FastAPI(title="ResearchIQ Document Worker", version="0.1.0")
class ProcessJob(BaseModel): paper_id: str; user_id: str

def clients():
    url=os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
    key=os.getenv("SUPABASE_SERVICE_ROLE_KEY"); gemini_key=os.getenv("GEMINI_API_KEY")
    if not all([url,key,gemini_key]): raise RuntimeError("Worker requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and GEMINI_API_KEY")
    return create_client(url,key),genai.Client(api_key=gemini_key)

def chunks_for_pages(pages: list[tuple[int,str]], size=1400, overlap=180):
    out=[]; carry=""; start_page=1; idx=0
    for page,text in pages:
        clean=re.sub(r"\s+"," ",text).strip()
        if not clean: continue
        if not carry: start_page=page
        pos=0
        while pos<len(clean):
            capacity=size-len(carry)
            piece=clean[pos:pos+max(capacity,1)]
            carry=(carry+" "+piece).strip(); pos+=len(piece)
            if len(carry)>=size:
                out.append({"chunk_index":idx,"page_start":start_page,"page_end":page,"content":carry});idx+=1
                carry=carry[-overlap:];start_page=page
            if len(piece)==0: break
    if carry.strip():out.append({"chunk_index":idx,"page_start":start_page,"page_end":pages[-1][0] if pages else start_page,"content":carry.strip()})
    return out

def embed_many(client: Any,texts: list[str],batch_size: int=24)->list[list[float]]:
    model=os.getenv("GEMINI_EMBEDDING_MODEL","gemini-embedding-001")
    batches=[texts[start:start+batch_size] for start in range(0,len(texts),batch_size)]
    def embed_batch(batch: list[str])->list[list[float]]:
        response=client.models.embed_content(model=model,contents=batch,config=types.EmbedContentConfig(output_dimensionality=1536))
        embeddings=response.embeddings or []
        if len(embeddings)!=len(batch):
            raise RuntimeError(f"Embedding service returned {len(embeddings)} vectors for {len(batch)} chunks.")
        vectors=[item.values for item in embeddings]
        if any(vector is None or len(vector)!=1536 for vector in vectors):
            raise RuntimeError("Embedding service returned a vector with an unexpected dimension.")
        return vectors
    if not batches: return []
    with ThreadPoolExecutor(max_workers=min(4,len(batches))) as pool:
        vectors=[vector for batch_vectors in pool.map(embed_batch,batches) for vector in batch_vectors]
    return vectors

def update_status(supabase: Any,paper_id: str,paper_patch: dict[str,Any],job_patch: dict[str,Any])->None:
    queries=[
        supabase.table("research_papers").update(paper_patch).eq("id",paper_id),
        supabase.table("processing_jobs").update(job_patch).eq("paper_id",paper_id),
    ]
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda query: query.execute(),queries))


@app.get("/health")
def health(): return {"status":"ok"}

@app.post("/process")
def process(job:ProcessJob,x_worker_secret:str|None=Header(default=None)):
    secret=os.getenv("WORKER_SECRET")
    if not secret or x_worker_secret!=secret: raise HTTPException(status_code=401,detail="Unauthorized worker request")
    supabase,ai=clients()
    rows=supabase.table("research_papers").select("*").eq("id",job.paper_id).eq("user_id",job.user_id).limit(1).execute().data or []
    row=rows[0] if rows else None
    if not row: raise HTTPException(status_code=404,detail="Paper not found for this user")
    if row["status"]=="completed": return {"status":"completed","paper_id":job.paper_id}
    started=time.perf_counter()
    try:
        update_status(supabase,job.paper_id,{"status":"extracting","error_message":None},{"status":"extracting","attempts":1,"started_at":"now()"})
        content=supabase.storage.from_("research-papers").download(row["storage_path"])
        downloaded=time.perf_counter()
        digest=hashlib.sha256(content).hexdigest()
        document=fitz.open(stream=content,filetype="pdf")
        if document.needs_pass: raise ValueError("This PDF is password protected.")
        if len(document)==0: raise ValueError("This PDF has no pages.")
        pages=[(i+1,page.get_text("text")) for i,page in enumerate(document)]
        text_length=sum(len(t.strip()) for _,t in pages)
        if text_length<40: raise ValueError("No selectable text found. This appears to be a scanned/image-only PDF; OCR is not configured, so it cannot be indexed yet.")
        pieces=chunks_for_pages(pages,size=2400,overlap=240)
        extracted=time.perf_counter()
        if not pieces: raise ValueError("No usable text was extracted from the PDF.")
        update_status(supabase,job.paper_id,{"status":"embedding","page_count":len(document)},{"status":"embedding"})
        vectors=embed_many(ai,[piece["content"] for piece in pieces])
        embedded=time.perf_counter()
        records=[{"paper_id":job.paper_id,"user_id":job.user_id,**piece,"embedding":vector} for piece,vector in zip(pieces,vectors)]
        update_status(supabase,job.paper_id,{"status":"indexing"},{"status":"indexing"})
        supabase.table("document_chunks").delete().eq("paper_id",job.paper_id).execute()
        for offset in range(0,len(records),100): supabase.table("document_chunks").insert(records[offset:offset+100]).execute()
        update_status(supabase,job.paper_id,{"status":"completed","error_message":None},{"status":"completed","completed_at":"now()","error_message":None})
        print(f"[worker] paper processed: pages={len(document)} chunks={len(records)} download={downloaded-started:.2f}s extract={extracted-downloaded:.2f}s embed={embedded-extracted:.2f}s index={time.perf_counter()-embedded:.2f}s total={time.perf_counter()-started:.2f}s")
        return {"status":"completed","paper_id":job.paper_id,"pages":len(document),"chunks":len(records),"sha256":digest}
    except Exception as exc:
        message=str(exc)[:1000]
        supabase.table("research_papers").update({"status":"failed","error_message":message}).eq("id",job.paper_id).execute()
        supabase.table("processing_jobs").update({"status":"failed","error_message":message}).eq("paper_id",job.paper_id).execute()
        raise HTTPException(status_code=422,detail=message)

