// The few Node calls that the test of the build script uses. The app has no Node types of its
// own: it runs in a webview, and only that one test touches the disk.
declare module "node:fs" {
  const fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options?: { recursive?: boolean }): void;
    mkdtempSync(prefix: string): string;
    readFileSync(path: string, encoding: "utf8"): string;
    rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
    writeFileSync(path: string, data: string): void;
  };
  export default fs;
}

declare module "node:os" {
  const os: { tmpdir(): string };
  export default os;
}

declare module "node:path" {
  const path: { join(...parts: string[]): string };
  export default path;
}
