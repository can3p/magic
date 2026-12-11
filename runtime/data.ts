// The user-data transport on `__magic.data` (DataTransport in core/contracts.ts): a live one that follows the
// core's change feed, and an in-memory fork for shadows.

import type {
  Change,
  CoreToRuntime,
  DataOp,
  DataTransport,
  Json,
  RuntimeToCore,
  StoredDoc,
} from "../core/contracts.ts";

type Subscriber = (changes: Change[], reset: boolean) => void;
const key = (collection: string, id: string) => `${collection}\u0000${id}`;
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Documents as of a seq, with subscribers; the part live and fork transports share. */
function makeStore(seed?: { seq: number; docs: StoredDoc[] }) {
  let seq = seed?.seq ?? 0;
  const docs = new Map<string, StoredDoc>();
  for (const d of seed?.docs ?? []) docs.set(key(d.collection, d.id), copy(d));
  const subs = new Set<Subscriber>();
  const notify = (changes: Change[], reset: boolean) => {
    for (const fn of [...subs]) {
      try {
        fn(changes, reset);
      } catch {
        // a failing subscriber does not stop the others
      }
    }
  };
  const apply = (op: DataOp) => {
    if (op.op === "put")
      docs.set(key(op.collection, op.id), { collection: op.collection, id: op.id, doc: copy(op.doc) });
    else docs.delete(key(op.collection, op.id));
  };
  return {
    get seq() {
      return seq;
    },
    set seq(n: number) {
      seq = n;
    },
    docs,
    apply,
    notify,
    subscribe(fn: Subscriber) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    current: (): { seq: number; docs: StoredDoc[] } => ({
      seq,
      docs: [...docs.values()].map((d) => copy(d)),
    }),
  };
}

export type LiveData = {
  transport: DataTransport;
  /** Handle a data.* message from the core; false when `msg` is not one. */
  onMessage(msg: CoreToRuntime): boolean;
  /** Ask for the feed after what is applied; call after every (re)connect. */
  sync(): void;
};

/** User data followed from the core: feed and snapshot in, writes out, acked or rejected. */
export function makeLiveData(send: (msg: RuntimeToCore) => void): LiveData {
  const s = makeStore();
  let nextId = 1;
  const pending = new Map<number, { resolve(): void; reject(e: Error): void }>();
  const waiting: { seq: number; id: number }[] = [];
  let ready!: () => void;
  const readyP = new Promise<void>((r) => {
    ready = r;
  });

  const settleAcks = () => {
    for (let i = waiting.length - 1; i >= 0; i--) {
      const w = waiting[i];
      if (w && w.seq <= s.seq) {
        waiting.splice(i, 1);
        pending.get(w.id)?.resolve();
        pending.delete(w.id);
      }
    }
  };

  const transport: DataTransport = {
    ready: readyP,
    current: s.current,
    subscribe: s.subscribe,
    write(ops) {
      const id = nextId++;
      return new Promise<void>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ t: "data.write", id, ops });
      });
    },
  };

  return {
    transport,
    sync: () => send({ t: "data.sync", since: s.seq }),
    onMessage(msg) {
      switch (msg.t) {
        case "data.feed": {
          const fresh = msg.changes.filter((c) => c.seq > s.seq);
          for (const c of fresh) s.apply(c);
          s.seq = Math.max(s.seq, msg.seq);
          if (fresh.length) s.notify(fresh, false);
          ready();
          settleAcks();
          return true;
        }
        case "data.snapshot": {
          s.docs.clear();
          for (const d of msg.docs) s.docs.set(key(d.collection, d.id), copy(d));
          s.seq = msg.seq;
          s.notify([], true);
          ready();
          settleAcks();
          return true;
        }
        case "data.ack": {
          if (!pending.has(msg.id)) return true;
          if (msg.seq <= s.seq) {
            pending.get(msg.id)?.resolve();
            pending.delete(msg.id);
          } else {
            // The feed carrying this write has not arrived: wait for it, and ask in case it was missed.
            waiting.push({ seq: msg.seq, id: msg.id });
            send({ t: "data.sync", since: s.seq });
          }
          return true;
        }
        case "data.reject": {
          pending.get(msg.id)?.reject(new Error(msg.error));
          pending.delete(msg.id);
          return true;
        }
        default:
          return false;
      }
    },
  };
}

/** A shadow's user data: a copy of the parent's, changed only in memory. */
export function makeForkData(seed: { seq: number; docs: StoredDoc[] }): DataTransport {
  const s = makeStore(seed);
  return {
    ready: Promise.resolve(),
    current: s.current,
    subscribe: s.subscribe,
    write(ops) {
      const changes: Change[] = [];
      for (const op of ops) {
        s.apply(op);
        s.seq += 1;
        changes.push({ ...copy(op as DataOp & { doc?: Json }), seq: s.seq, ts: Date.now() } as Change);
      }
      s.notify(changes, false);
      return Promise.resolve();
    },
  };
}
