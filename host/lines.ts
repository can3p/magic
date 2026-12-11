/** Splits a byte or text stream into lines, however the chunks fall. */
export class LineReader {
  private buf = "";
  private decoder = new TextDecoder();

  /** Feeds a chunk; returns the complete lines (without `\n`, empty ones skipped). */
  push(chunk: Uint8Array | string): string[] {
    this.buf += typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    const parts = this.buf.split("\n");
    this.buf = parts.pop() ?? "";
    return parts.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
  }
}
