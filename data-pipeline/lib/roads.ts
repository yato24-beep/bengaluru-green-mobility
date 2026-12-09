/**
 * Small A* over the car-passable road graph, used to give bus hops real geometry
 * instead of a straight line between stops. One instance is reused so scratch
 * arrays and a stop-pair cache survive across patterns.
 */
import { EDGE_FLAG } from '@zephyr/shared';
import type { RoadGraph } from '../../apps/api/src/engine/graph.js';

class Heap {
  private nodes: number[] = [];
  private costs: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, cost: number): void {
    this.nodes.push(node);
    this.costs.push(cost);
    let index = this.nodes.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.costs[parent]! <= this.costs[index]!) break;
      this.swap(index, parent);
      index = parent;
    }
  }

  pop(): { node: number; cost: number } | null {
    if (this.nodes.length === 0) return null;
    const top = { node: this.nodes[0]!, cost: this.costs[0]! };
    const lastNode = this.nodes.pop()!;
    const lastCost = this.costs.pop()!;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.costs[0] = lastCost;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < this.nodes.length && this.costs[left]! < this.costs[smallest]!) smallest = left;
        if (right < this.nodes.length && this.costs[right]! < this.costs[smallest]!) smallest = right;
        if (smallest === index) break;
        this.swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    [this.nodes[a], this.nodes[b]] = [this.nodes[b]!, this.nodes[a]!];
    [this.costs[a], this.costs[b]] = [this.costs[b]!, this.costs[a]!];
  }
}

function metres(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const midLat = ((aLat + bLat) / 2) * (Math.PI / 180);
  return Math.hypot((bLon - aLon) * 110_574 * Math.cos(midLat), (bLat - aLat) * 110_574);
}

export class RoadRouter {
  private readonly dist: Float64Array;
  private readonly prevEdge: Int32Array;
  private readonly stamp: Uint32Array;
  private generation = 0;
  private readonly cache = new Map<string, Array<[number, number]> | null>();

  constructor(private readonly graph: RoadGraph) {
    this.dist = new Float64Array(graph.nodeCount);
    this.prevEdge = new Int32Array(graph.nodeCount);
    this.stamp = new Uint32Array(graph.nodeCount);
  }

  /**
   * Shortest drivable path between two coordinates.
   * Returns null when the stops are not connected within the distance budget.
   */
  path(
    fromLat: number,
    fromLon: number,
    toLat: number,
    toLon: number,
    maxDetour = 2.6,
  ): Array<[number, number]> | null {
    const key = `${fromLat.toFixed(5)},${fromLon.toFixed(5)}>${toLat.toFixed(5)},${toLon.toFixed(5)}`;
    if (this.cache.has(key)) return this.cache.get(key) ?? null;

    const start = this.graph.nearestNode(fromLat, fromLon, 450, EDGE_FLAG.CAR);
    const goal = this.graph.nearestNode(toLat, toLon, 450, EDGE_FLAG.CAR);
    if (!start || !goal) {
      this.cache.set(key, null);
      return null;
    }

    const straight = metres(fromLat, fromLon, toLat, toLon);
    const budget = Math.min(12_000, Math.max(400, straight * maxDetour + 700));
    const [goalLat, goalLon] = this.graph.nodeLatLon(goal.node);

    this.generation += 1;
    const gen = this.generation;
    const heap = new Heap();
    const startNode = start.node;
    this.dist[startNode] = 0;
    this.stamp[startNode] = gen;
    this.prevEdge[startNode] = -1;
    heap.push(startNode, straight);

    let found = false;
    while (heap.size > 0) {
      const current = heap.pop()!;
      if (current.cost - metres(...this.graph.nodeLatLon(current.node), goalLat, goalLon) > budget) continue;
      if (current.node === goal.node) {
        found = true;
        break;
      }
      if (this.stamp[current.node] !== gen) continue;

      const startEdge = this.graph.outStart[current.node]!;
      const endEdge = this.graph.outStart[current.node + 1]!;
      for (let i = startEdge; i < endEdge; i += 1) {
        const edge = this.graph.outEdges[i]!;
        if (!this.graph.has(edge, EDGE_FLAG.CAR)) continue;
        const next = this.graph.edgeTo[edge]!;
        const cost = this.dist[current.node]! + this.graph.edgeLen[edge]!;
        if (cost > budget) continue;
        if (this.stamp[next] === gen && this.dist[next]! <= cost) continue;
        this.stamp[next] = gen;
        this.dist[next] = cost;
        this.prevEdge[next] = edge;
        const [lat, lon] = this.graph.nodeLatLon(next);
        heap.push(next, cost + metres(lat, lon, goalLat, goalLon));
      }
    }

    if (!found) {
      this.cache.set(key, null);
      return null;
    }

    const edges: number[] = [];
    let node = goal.node;
    let guard = 0;
    while (node !== startNode && guard < 20_000) {
      const edge = this.prevEdge[node]!;
      if (edge < 0) break;
      edges.push(edge);
      node = this.graph.edgeFrom[edge]!;
      guard += 1;
    }
    edges.reverse();

    const coords: Array<[number, number]> = [[fromLon, fromLat]];
    for (const edge of edges) {
      const polyline = this.graph.edgePolyline(edge);
      for (const point of polyline) coords.push(point);
    }
    coords.push([toLon, toLat]);

    this.cache.set(key, coords);
    return coords;
  }
}
