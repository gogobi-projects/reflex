"""Local adapters and deterministic generation. No network dependencies."""

import base64
import csv
import hashlib
import io
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field

import pypdfium2 as pdf
from markdown_it import MarkdownIt

VERSION = 1


def fingerprint(data: bytes):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class Rules:
    delimiter: str = "::"
    ignore: str = "#ignore"
    reverse: bool = False
    ocr: bool = False
    bold: bool = True
    highlight: bool = True


@dataclass
class Block:
    excerpt: str
    location: str
    context: str = ""
    pair: tuple[str, str] | None = None
    kind: str = "definition"
    image: str | None = None
    uncertain: bool = False


@dataclass
class Document:
    blocks: list[Block] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def quizlet(raw, rules):
    stream = io.StringIO(raw.decode("utf-8-sig"), newline="")
    sample = stream.getvalue()[:8192]
    try:
        sep = csv.Sniffer().sniff(sample, delimiters="\t,;").delimiter
    except csv.Error:
        sep = max(("\t", ",", ";"), key=sample.count)
    doc = Document()
    reader = csv.reader(stream, delimiter=sep, strict=True)
    for row in reader:
        if not row or not any(x.strip() for x in row):
            continue
        if len(row) != 2 or not all(x.strip() for x in row):
            raise ValueError(f"Expected term and definition on row {reader.line_num}")
        q, a = (x.strip() for x in row)
        if reader.line_num == 1 and (q.lower(), a.lower()) in {
            ("term", "definition"),
            ("question", "answer"),
        }:
            continue
        doc.blocks.append(
            Block(sep.join(row), f"Row {reader.line_num}", pair=(q, a), kind="export")
        )
    if not doc.blocks:
        raise ValueError("No term/definition pairs found")
    if rules.reverse:
        answers = {}
        for block in doc.blocks:
            q, a = block.pair
            answers.setdefault(a.casefold(), set()).add(q.casefold())
        for block in doc.blocks.copy():
            q, a = block.pair
            if len(answers[a.casefold()]) == 1:
                doc.blocks.append(
                    Block(block.excerpt, block.location, pair=(a, q), kind="reverse")
                )
    return doc


def markdown(raw, rules):
    text = raw.decode("utf-8-sig")
    if "\x00" in text:
        raise ValueError("Expected UTF-8 text, received binary data")
    doc = Document()
    headings = {}
    items = []
    table = None
    row = []
    ignored = None
    ignored_item = None
    tokens = MarkdownIt().enable("table").parse(text)
    for i, t in enumerate(tokens):
        prev = tokens[i - 1].type
        if t.type == "heading_open":
            level = int(t.tag[1])
            headings = {k: v for k, v in headings.items() if k < level}
            if ignored and level <= ignored:
                ignored = None
        if t.type == "list_item_open":
            items.append("")
        if t.type == "list_item_close":
            if ignored_item == len(items):
                ignored_item = None
            items.pop()
        if t.type == "table_open":
            table = []
        if t.type == "table_close":
            table = None
        if t.type == "tr_open":
            row = []
            line = t.map[0] + 1
        if t.type == "tr_close" and not ignored:
            if not table:
                table = row
            elif row and row[0] and rules.ignore not in " ".join(row):
                context = " › ".join(headings.values())
                for label, value in zip(table[1:], row[1:]):
                    if value and label:
                        doc.blocks.append(
                            Block(
                                " | ".join(row),
                                f"Line {line}",
                                context,
                                (f"{row[0]} — {label}?", value),
                                "table",
                            )
                        )
        if t.type != "inline":
            continue
        if table is not None:
            row.append(t.content.strip())
            continue
        if prev == "heading_open":
            if not ignored and rules.ignore in t.content:
                ignored = level
            headings[level] = t.content.strip()
            continue
        if ignored:
            continue
        for offset, rawline in enumerate(t.content.splitlines()):
            if items and rules.ignore in rawline and not ignored_item:
                ignored_item = len(items)
            if ignored_item or not rawline.strip() or rules.ignore in rawline:
                continue
            if items:
                items[-1] = rawline.strip().rstrip(":")
            context = " › ".join(x for x in [*headings.values(), *items[:-1]] if x)
            doc.blocks.append(Block(rawline, f"Line {t.map[0] + offset + 1}", context))
    return doc


def pdf_notes(raw, rules):
    doc = Document()
    with pdf.PdfDocument(raw) as book:
        for index in range(len(book)):
            page = book[index]
            try:
                tp = page.get_textpage()
                text = tp.get_text_range()
                uncertain = sum(c.isalnum() for c in text) < 4 or "\ufffd" in text
                if uncertain and not rules.ocr:
                    doc.warnings.append(
                        f"Page {index + 1}: insufficient embedded text. Try local OCR or transcribe manually."
                    )
                    continue
                scale = min(2.5, 1800 / max(page.get_size()))
                bitmap = page.render(scale=scale)
                pic = bitmap.to_pil().convert("RGB")
                if uncertain:
                    png = io.BytesIO()
                    pic.save(png, "PNG")
                    result = subprocess.run(
                        ["tesseract", "stdin", "stdout"],
                        input=png.getvalue(),
                        capture_output=True,
                        timeout=60,
                        check=True,
                    )
                    text = result.stdout.decode("utf-8")
                    doc.warnings.append(
                        f"Page {index + 1}: OCR is uncertain. Verify against the original."
                    )
                pic.thumbnail((960, 1280))
                jpg = io.BytesIO()
                pic.save(jpg, "JPEG", quality=75)
                uri = (
                    "data:image/jpeg;base64,"
                    + base64.b64encode(jpg.getvalue()).decode()
                )
                for n, match in enumerate(re.finditer(r"[^\r\n]+", text), 1):
                    location = f"Page {index + 1}, line {n}"
                    if not uncertain:
                        start = match.start()
                        count = tp.count_rects(start, len(match[0]))
                        if count:
                            location += " · PDF box " + ", ".join(
                                f"{x:.1f}" for x in tp.get_rect(0)
                            )
                    doc.blocks.append(
                        Block(match[0], location, image=uri, uncertain=uncertain)
                    )
            finally:
                page.close()
    return doc


ADAPTERS: dict[str, Callable[[bytes, Rules], Document]] = {
    ".md": markdown,
    ".txt": markdown,
    ".csv": quizlet,
    ".tsv": quizlet,
    ".pdf": pdf_notes,
}
PATTERN = re.compile(
    r"^(.{1,100}?)(?:\s+(is defined as|refers to|consists of|is caused by|is measured in)\s+|\s*(:|=)\s*)(.+)$",
    re.IGNORECASE,
)
PROMPTS = {
    "is caused by": "What causes {}?",
    "is measured in": "What units measure {}?",
    "consists of": "What does {} consist of?",
    "refers to": "What does {} refer to?",
    "is defined as": "How is {} defined?",
    ":": "What is {}?",
    "=": "{} = ?",
}


def proposals(block, rules):
    if block.pair:
        yield *block.pair, block.kind, 0.99
        return
    s = re.sub(r"(?<!\w)#(?:flashcard|exam)\b", "", block.excerpt).strip()
    if rules.ignore in s:
        return
    if rules.delimiter and rules.delimiter in s:
        yield *s.split(rules.delimiter, 1), "explicit", 0.99
        return
    clean = s.replace("**", "").replace("==", "")
    m = PATTERN.match(clean.strip("$"))
    if m:
        term, words, op, answer = m.groups()
        if term.casefold() in {
            "it",
            "he",
            "she",
            "they",
            "this",
            "that",
            "these",
            "those",
        }:
            return
        yield (
            PROMPTS[(words or op).lower()].format(term),
            answer,
            "equation" if op == "=" else "definition",
            0.95,
        )
        return
    for mark in (["**"] if rules.bold else []) + (["=="] if rules.highlight else []):
        if s.count(mark) >= 2:
            left, value, right = s.split(mark, 2)
            if len((left + right).strip()) > 5:
                yield left + "[…]" + right, value, "cloze", 0.85
            return
    numeric = re.search(
        r"\b\d+(?:\.\d+)?\s*(?:kg|km|mg|mol|mm|cm|mL|°C|Hz|Pa|m/s|s)\b", s
    )
    if numeric:
        yield (
            s[: numeric.start()] + "[…]" + s[numeric.end() :],
            numeric[0],
            "cloze",
            0.82,
        )


def generate(doc, rules):
    seen = set()
    keys = {}
    for block in doc.blocks:
        for q, a, kind, score in proposals(block, rules):
            q, a = q.strip(), a.strip()
            if (
                not q
                or not a
                or len(a) > 500
                or len(q) > 300
                or "\ufffd" in q + a
                or q.casefold() == a.casefold()
            ):
                doc.warnings.append(
                    f"{block.location}: skipped unusable question or answer"
                )
                continue
            if block.context:
                q = f"{block.context} · {q}"
            pair = (q.casefold(), a.casefold())
            if pair in seen:
                continue
            seen.add(pair)
            stem = f"{kind}:{' '.join(q.casefold().split())}"
            keys[stem] = keys.get(stem, 0) + 1
            key = fingerprint(f"{stem}:{keys[stem]}".encode())[:32]
            if (
                block.uncertain
                or len(a) > 200
                or (len(a) > 2 and a.casefold() in q.casefold())
                or keys[stem] > 1
            ):
                score = min(score, 0.4)
            card = {
                "key": key,
                "question": q,
                "answer": a,
                "excerpt": block.excerpt,
                "location": block.location,
                "generator": kind,
                "confidence": score,
            }
            if block.image:
                card["image"] = block.image
                card["mask"] = {"x": 0, "y": 0, "width": 1, "height": 1}
            yield card
