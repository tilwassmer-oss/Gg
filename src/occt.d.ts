declare module 'occt-import-js' {
  interface OcctMesh {
    name?: string;
    attributes: { position: { array: number[] }; normal?: { array: number[] } };
    index: { array: number[] };
  }
  interface OcctResult {
    success: boolean;
    meshes: OcctMesh[];
  }
  interface Occt {
    ReadStepFile(content: Uint8Array, params: Record<string, unknown> | null): OcctResult;
  }
  export default function occtimportjs(opts?: { locateFile?: (path: string) => string }): Promise<Occt>;
}
