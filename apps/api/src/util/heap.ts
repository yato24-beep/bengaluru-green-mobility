/**
 * Binary min-heap over primitives, reused across searches to avoid per-node objects
 * (a big chunk of the memory budget on a small instance).
 */
export class MinHeap {
  private keys: Float64Array;
  private values: Int32Array;
  private length = 0;

  constructor(capacity = 1024) {
    this.keys = new Float64Array(capacity);
    this.values = new Int32Array(capacity);
  }

  get size(): number {
    return this.length;
  }

  clear(): void {
    this.length = 0;
  }

  private grow(): void {
    const nextKeys = new Float64Array(this.keys.length * 2);
    const nextValues = new Int32Array(this.values.length * 2);
    nextKeys.set(this.keys);
    nextValues.set(this.values);
    this.keys = nextKeys;
    this.values = nextValues;
  }

  push(key: number, value: number): void {
    if (this.length === this.keys.length) this.grow();
    let i = this.length;
    this.length += 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.keys[i] = this.keys[parent]!;
      this.values[i] = this.values[parent]!;
      i = parent;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }

  pop(): { key: number; value: number } | null {
    if (this.length === 0) return null;
    const topKey = this.keys[0]!;
    const topValue = this.values[0]!;
    this.length -= 1;
    if (this.length > 0) {
      const lastKey = this.keys[this.length]!;
      const lastValue = this.values[this.length]!;
      let i = 0;
      const half = this.length >> 1;
      while (i < half) {
        let child = 2 * i + 1;
        const right = child + 1;
        if (right < this.length && this.keys[right]! < this.keys[child]!) child = right;
        if (this.keys[child]! >= lastKey) break;
        this.keys[i] = this.keys[child]!;
        this.values[i] = this.values[child]!;
        i = child;
      }
      this.keys[i] = lastKey;
      this.values[i] = lastValue;
    }
    return { key: topKey, value: topValue };
  }
}
