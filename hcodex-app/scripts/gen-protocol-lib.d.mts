export function refreshProtocol(options: {
  /** The folder of the generated types. */
  out: string;
  /** Where new types are written before they replace `out`; on the same disk. */
  next: string;
  /** What identifies the binary; empty when it cannot be told, which generates every time. */
  stamp: string;
  force: boolean;
  /** Writes the types into the empty folder `dir`, or throws. */
  generate: (dir: string) => void;
}): "fresh" | "generated" | "kept";
