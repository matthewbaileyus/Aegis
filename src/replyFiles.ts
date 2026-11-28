export type ReplyFile = { id: string; name: string; blob?: Blob; url?: string };
export type ReplyEvent = { turn: string; file?: ReplyFile };
const bus = new EventTarget();

export function subscribeReplies(listener: (event: ReplyEvent) => void) {
  const receive = (event: Event) => listener((event as CustomEvent<ReplyEvent>).detail);
  bus.addEventListener("reply", receive);
  return () => bus.removeEventListener("reply", receive);
}

export class ReplyTurn {
  readonly id = crypto.randomUUID();
  private playing = 0;
  private captures = 0;
  private complete = false;
  private finished = false;

  add(file: ReplyFile) {
    bus.dispatchEvent(new CustomEvent("reply", { detail: { turn: this.id, file } }));
  }
  holdCapture() {
    this.captures++;
    return () => { this.captures--; this.finishIfReady(); };
  }
  audioStarted() { this.playing++; }
  audioEnded() { this.playing--; this.finishIfReady(); }
  end() { this.complete = true; this.finishIfReady(); }
  private finishIfReady() {
    if (!this.complete || this.playing > 0 || this.captures > 0 || this.finished) return;
    this.finished = true;
    bus.dispatchEvent(new CustomEvent("reply", { detail: { turn: this.id } }));
  }
}

export function linkedFile(name: string, address: string): ReplyFile {
  const url = new URL(address);
  if (url.protocol !== "https:") throw new Error("An HTTPS file link is required.");
  return { id: crypto.randomUUID(), name: name || "Shared file", url: url.href };
}

export function inlineFile(name: string, type: string, data: string): ReplyFile {
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  return { id: crypto.randomUUID(), name: name || "Shared " + type.split(";")[0],
    blob: new Blob([bytes], { type }) };
}

