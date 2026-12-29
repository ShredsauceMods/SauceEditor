import type { LevelObject } from "@sauce/format";
import { dbGet, dbSet } from "./store";

/**
 * Groups: named sets of objects that are selected, hidden and moved as one. The game's level format
 * has no place for them, so they're kept on this computer, next to the level's id or file name.
 */
export interface Group { id: string; name: string; members: number[] }
interface Stored { groups: { name: string; members: [number, string][] }[] }

export class Groups {
  list: Group[] = [];
  private keys: string[] = [];
  private timer = 0;
  private n = 0;
  constructor(private objects: () => LevelObject[]) {}

  of(id: number): Group | undefined { return this.list.find((g) => g.members.includes(id)); }
  /** Members that still exist. */
  live(g: Group): number[] { const have = new Set(this.objects().map((o) => o.id)); return g.members.filter((m) => have.has(m)); }
  /** Groups with something in them. */
  shown(): { group: Group; ids: number[] }[] {
    const have = new Set(this.objects().map((o) => o.id));
    return this.list.map((group) => ({ group, ids: group.members.filter((m) => have.has(m)) })).filter((x) => x.ids.length);
  }
  private free(name: string): string {
    const used = new Set(this.shown().map((x) => x.group.name));
    if (!used.has(name)) return name;
    const base = name.replace(/ \d+$/, "");
    for (let i = 2; ; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
  }
  make(ids: number[], name = "Group"): Group {
    const s = new Set(ids);
    for (const g of this.list) g.members = g.members.filter((m) => !s.has(m));
    const g = { id: `g${Date.now()}-${this.n++}`, name: this.free(name), members: [...s] };
    this.list = [...this.list.filter((x) => x.members.length), g];
    this.save();
    return g;
  }
  remove(gs: Group[]): void { this.list = this.list.filter((g) => !gs.includes(g)); this.save(); }
  rename(g: Group, name: string): void { g.name = name; this.save(); }
  /** Copies of grouped objects become a group of their own. */
  copied(pairs: [number, number][]): void {
    const by = new Map<Group, number[]>();
    for (const [old, now] of pairs) { const g = this.of(old); if (g) by.set(g, [...(by.get(g) ?? []), now]); }
    for (const [g, ids] of by) if (ids.length > 1) this.make(ids, g.name);
  }
  /** New objects that take the place of old ones join their group. */
  replaced(old: Iterable<number>, now: number[]): void {
    const gs = new Set([...old].map((id) => this.of(id)));
    const g = [...gs][0];
    if (gs.size !== 1 || !g) return;
    g.members = [...new Set([...g.members, ...now])];
    this.save();
  }
  snapshot(): Group[] { return this.list.map((g) => ({ ...g, members: [...g.members] })); }
  restore(s: unknown): void { if (Array.isArray(s)) { this.list = (s as Group[]).map((g) => ({ ...g, members: [...g.members] })); this.save(); } }

  /** Remember under these names from now on (level id, file). */
  use(keys: string[]): void { this.keys = [...new Set(keys.filter(Boolean))]; }
  addKey(k: string): void { if (k && !this.keys.includes(k)) this.keys.push(k); this.save(); }
  async load(): Promise<void> {
    this.list = [];
    const type = new Map(this.objects().map((o) => [o.id, o.prefab]));
    for (const k of this.keys) {
      const s = await dbGet<Stored>("groups", k);
      if (!s?.groups?.length) continue;
      this.list = s.groups.map((g) => ({ id: `g${Date.now()}-${this.n++}`, name: g.name, members: g.members.filter(([id, p]) => type.get(id) === p).map(([id]) => id) })).filter((g) => g.members.length);
      if (this.list.length) return;
    }
  }
  save(): void { clearTimeout(this.timer); this.timer = setTimeout(() => this.write(), 400) as unknown as number; }
  private write(): void {
    this.timer = 0;
    const type = new Map(this.objects().map((o) => [o.id, o.prefab]));
    const s: Stored = { groups: this.shown().map((x) => ({ name: x.group.name, members: x.ids.map((id) => [id, type.get(id)!] as [number, string]) })) };
    for (const k of this.keys) void dbSet("groups", k, s);
  }
  /** Write now, before another level takes this one's place. */
  flush(): void { if (this.timer) { clearTimeout(this.timer); this.write(); } }
}
