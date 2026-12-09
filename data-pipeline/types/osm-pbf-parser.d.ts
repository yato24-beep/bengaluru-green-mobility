declare module 'osm-pbf-parser' {
  export interface OsmItem {
    type: 'node' | 'way' | 'relation';
    id: number;
    lat?: number;
    lon?: number;
    refs?: number[];
    tags?: Record<string, string>;
    members?: Array<{ type: string; id: number; role: string }>;
  }
  export default function parse(): NodeJS.ReadWriteStream;
}
