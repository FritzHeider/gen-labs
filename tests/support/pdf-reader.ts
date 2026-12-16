import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  decodePDFRawStream,
} from "pdf-lib";

/** Reads back what a generated PDF page actually shows: its text runs and the images it draws. */

export interface PdfDrawnImage {
  /** Resource name the content stream draws with `Do`. */
  name: string;
  width: number;
  height: number;
  /** `DCTDecode` for an embedded JPEG, `FlateDecode` for an embedded PNG. */
  filter: string;
  /** Encoded bytes for a JPEG; raw 8-bit samples (row by row) for a PNG. */
  data: Uint8Array;
  /** How many times the page draws it. */
  drawCount: number;
}

export interface PdfPageContent {
  /** One entry per text-showing operator, in drawing order. */
  textRuns: string[];
  /** All text runs joined by single spaces: wrapped lines read as one sentence. */
  text: string;
  images: PdfDrawnImage[];
}

function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
  return stream.getContents();
}

function pageContentStream(doc: PDFDocument, pageIndex: number): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.Contents();
  const streams: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let idx = 0; idx < contents.size(); idx++) {
      const item = doc.context.lookup(contents.get(idx));
      if (item instanceof PDFStream) streams.push(item);
    }
  } else if (contents instanceof PDFStream) {
    streams.push(contents);
  }
  return streams.map((stream) => Buffer.from(streamBytes(stream)).toString("latin1")).join("\n");
}

function decodeLiteralString(raw: string): string {
  return raw.replace(/\\(\d{1,3}|[\s\S])/g, (_match, esc: string) => {
    if (/^\d/.test(esc)) return String.fromCharCode(parseInt(esc, 8));
    if (esc === "n") return "\n";
    if (esc === "r") return "\r";
    if (esc === "t") return "\t";
    return esc;
  });
}

function filterName(dict: PDFDict): string {
  const filter = dict.lookup(PDFName.of("Filter"));
  if (filter instanceof PDFName) return filter.decodeText();
  if (filter instanceof PDFArray && filter.size() > 0) {
    const first = filter.lookup(0);
    if (first instanceof PDFName) return first.decodeText();
  }
  return "";
}

/** Text and images of one page of a PDF produced with pdf-lib's standard (single-byte) fonts. */
export function readPdfPage(doc: PDFDocument, pageIndex: number): PdfPageContent {
  const content = pageContentStream(doc, pageIndex);

  const textRuns: string[] = [];
  const textOp = /<([0-9A-Fa-f\s]*)>\s*Tj|\(((?:\\[\s\S]|[^\\)])*)\)\s*Tj/g;
  for (let match = textOp.exec(content); match; match = textOp.exec(content)) {
    if (match[1] !== undefined) {
      textRuns.push(Buffer.from(match[1].replace(/\s+/g, ""), "hex").toString("latin1"));
    } else {
      textRuns.push(decodeLiteralString(match[2]));
    }
  }

  const drawCounts = new Map<string, number>();
  const drawOp = /\/([^\s/<>[\]()]+)\s+Do\b/g;
  for (let match = drawOp.exec(content); match; match = drawOp.exec(content)) {
    drawCounts.set(match[1], (drawCounts.get(match[1]) ?? 0) + 1);
  }

  const images: PdfDrawnImage[] = [];
  const resources = doc.getPage(pageIndex).node.Resources();
  const xObjects = resources?.lookup(PDFName.of("XObject"));
  if (xObjects instanceof PDFDict) {
    for (const [key, value] of xObjects.entries()) {
      const name = key.decodeText();
      const drawCount = drawCounts.get(name) ?? 0;
      if (drawCount === 0) continue;
      const target = value instanceof PDFRef ? doc.context.lookup(value) : value;
      if (!(target instanceof PDFStream)) continue;
      const subtype = target.dict.lookup(PDFName.of("Subtype"));
      if (!(subtype instanceof PDFName) || subtype.decodeText() !== "Image") continue;
      const width = target.dict.lookup(PDFName.of("Width"));
      const height = target.dict.lookup(PDFName.of("Height"));
      const filter = filterName(target.dict);
      images.push({
        name,
        width: width instanceof PDFNumber ? width.asNumber() : 0,
        height: height instanceof PDFNumber ? height.asNumber() : 0,
        filter,
        // A JPEG is kept encoded so it can be decoded as a picture; anything else is inflated
        data: filter === "DCTDecode" ? target.getContents() : streamBytes(target),
        drawCount,
      });
    }
  }

  return { textRuns, text: textRuns.join(" ").replace(/\s+/g, " ").trim(), images };
}

/** Every page of the document, in order. */
export function readPdfPages(doc: PDFDocument): PdfPageContent[] {
  return doc.getPages().map((_page, idx) => readPdfPage(doc, idx));
}
