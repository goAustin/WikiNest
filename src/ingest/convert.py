"""Markitdown ingest seam (ARCHITECTURE §3.5): one source — local path or URL — in,
markdown out. Coarse and stateless: knows nothing about the wiki, the agent, or git.

Invoked as a subprocess by ``src/ingest/convert.ts``. Markdown is written to stdout;
diagnostics go to stderr. A non-zero exit means "no usable markdown" (missing dep,
conversion error, or empty result) — the TS side turns that into a clean ingest
failure (rollback, no commit), so we never feed the agent an empty source.

    python convert.py <path-or-url>
"""

import sys
import warnings

# pydub warns about missing ffmpeg at import even when no audio is involved; keep stderr
# clean so a real failure's message isn't buried (audio quality still depends on ffmpeg).
warnings.filterwarnings("ignore", message="Couldn't find ffmpeg or avconv")

try:
    from markitdown import MarkItDown
except ModuleNotFoundError as exc:  # becomes the "run pnpm ingest:setup" hint on the TS side
    print(f"markitdown not importable: {exc}", file=sys.stderr)
    raise SystemExit(1)


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: convert.py <path-or-url>", file=sys.stderr)
        return 2

    src = sys.argv[1]
    md = MarkItDown(enable_plugins=False)
    try:
        # URLs go through convert_uri (handles http(s), data:, file: and PDF/HTML-at-URL);
        # everything else is a local path.
        result = (
            md.convert_uri(src)
            if src.startswith(("http://", "https://"))
            else md.convert(src)
        )
    except Exception as exc:  # surface a clean one-liner, not a raw traceback, to the TS side
        print(f"markitdown could not convert {src}: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    text = result.markdown
    if not text or not text.strip():
        print(f"markitdown produced no text for {src}", file=sys.stderr)
        return 1

    sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
