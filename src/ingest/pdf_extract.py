"""PDF ingest route (ARCHITECTURE §3.5): one PDF in, markdown out + embedded images
extracted losslessly to disk. Coarse and stateless — knows nothing about the wiki,
the agent, or git. Invoked as a subprocess by ``src/ingest/convert.ts``.

Why a dedicated script (not markitdown): markitdown drops images. Here we use PyMuPDF
to (1) extract every embedded raster image at its ORIGINAL bytes (lossless — no
re-encode) and (2) interleave the images with the text in reading order, emitting
markdown image links so the agent reads the text first and views referenced images on
demand (llm-wiki.md). Images are the captured source, so they live under raw/assets/.

    python pdf_extract.py <pdf-path> <assets-dir-abs> <link-prefix>

- markdown → stdout; diagnostics → stderr; non-zero exit = "no usable markdown" (the
  TS side turns that into a clean ingest rollback, never feeding the agent an empty/
  garbage source).
- <assets-dir-abs> is where image files are written (created only if images exist).
- <link-prefix> is the POSIX path used in the markdown links, relative to the .md file
  in raw/ (e.g. "assets/<slug>"). The script just prepends it to each filename.
- Scanned / text-less PDFs (no extractable text layer) exit non-zero with a clear
  message — OCR-of-scanned-pages is intentionally not handled in this cut.
- Image writes are staged in a temp dir and moved into <assets-dir-abs> only after the
  whole PDF parses, so a mid-run crash leaves nothing under raw/.
"""

import os
import shutil
import sys
import tempfile

try:
    import pymupdf  # PyMuPDF >= 1.24 exposes the top-level name
except ModuleNotFoundError:  # older wheels only ship the legacy `fitz` alias
    try:
        import fitz as pymupdf
    except ModuleNotFoundError as exc:  # becomes the "run pnpm ingest:setup" hint on the TS side
        print(f"pymupdf not importable: {exc}", file=sys.stderr)
        raise SystemExit(1)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")  # PDF text is frequently non-ASCII


def _block_text(block) -> str:
    """Join a text block's spans/lines into plain text."""
    lines = []
    for line in block.get("lines", []):
        lines.append("".join(span.get("text", "") for span in line.get("spans", [])))
    return "\n".join(lines)


def _overlap_area(bbox, rect) -> float:
    """Area of intersection between a dict-block bbox (tuple) and an image Rect."""
    x0, y0 = max(bbox[0], rect.x0), max(bbox[1], rect.y0)
    x1, y1 = min(bbox[2], rect.x1), min(bbox[3], rect.y1)
    return (x1 - x0) * (y1 - y0) if x1 > x0 and y1 > y0 else 0.0


def _match_xref(bbox, rects_by_xref):
    """Map an image block to the embedded image (xref) it renders, by bbox overlap.
    Falls back to the page's only image when there's exactly one and no overlap."""
    if bbox:
        best, best_area = None, 0.0
        for xref, rects in rects_by_xref.items():
            for rect in rects:
                area = _overlap_area(bbox, rect)
                if area > best_area:
                    best, best_area = xref, area
        if best is not None:
            return best
    return next(iter(rects_by_xref)) if len(rects_by_xref) == 1 else None


def main() -> int:
    if len(sys.argv) != 4:
        print("usage: pdf_extract.py <pdf-path> <assets-dir> <link-prefix>", file=sys.stderr)
        return 2
    pdf_path, assets_dir, link_prefix = sys.argv[1], sys.argv[2], sys.argv[3]

    try:
        doc = pymupdf.open(pdf_path)
    except Exception as exc:  # surface a clean one-liner, not a raw traceback
        print(f"could not open PDF {pdf_path}: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    staging = tempfile.mkdtemp(prefix="wiki-pdf-")
    written: dict[int, str] = {}  # xref -> filename (dedup: extract bytes once, link N times)
    parts: list[str] = []
    any_text = False

    try:
        for page in doc:
            # Image rectangles per xref, used to place each image block in reading order.
            rects_by_xref: dict[int, list] = {}
            for img in page.get_images(full=True):
                xref = img[0]
                try:
                    rects = page.get_image_rects(xref)
                except Exception:
                    rects = []
                if rects:
                    rects_by_xref[xref] = list(rects)

            # get_text("dict") returns text (type 0) and image (type 1) blocks already
            # ordered for reading; preserve that order so images sit where they appear.
            for block in page.get_text("dict").get("blocks", []):
                if block.get("type") == 0:
                    text = _block_text(block)
                    if text.strip():
                        any_text = True
                        parts.append(text)
                elif block.get("type") == 1:
                    xref = _match_xref(block.get("bbox"), rects_by_xref)
                    if xref is None:
                        continue  # vector/untraceable image — skip rather than embed a guess
                    fname = written.get(xref)
                    if fname is None:
                        info = doc.extract_image(xref)  # ORIGINAL bytes — lossless
                        if not info or not info.get("image"):
                            continue
                        fname = f"img-{xref}.{info.get('ext', 'png')}"
                        with open(os.path.join(staging, fname), "wb") as fh:
                            fh.write(info["image"])
                        written[xref] = fname
                    parts.append(f"![]({link_prefix}/{fname})")
            parts.append("")  # page separator

        # Scanned / image-only / empty PDFs have no text layer → fail clearly (no OCR yet).
        if not any_text:
            why = (
                "looks like a scanned PDF; no extractable text layer (PDF OCR is not yet supported)"
                if written
                else "no extractable text or images"
            )
            print(f"{pdf_path}: {why}", file=sys.stderr)
            return 1

        # Commit images into the assets dir only now that the whole PDF parsed.
        if written:
            os.makedirs(assets_dir, exist_ok=True)
            for fname in written.values():
                shutil.move(os.path.join(staging, fname), os.path.join(assets_dir, fname))

        sys.stdout.write("\n".join(parts).strip() + "\n")
        return 0
    except Exception as exc:
        print(f"failed to extract {pdf_path}: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    finally:
        doc.close()
        shutil.rmtree(staging, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
