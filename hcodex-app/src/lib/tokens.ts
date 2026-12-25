/** `950`, `1.2k`, `48k`: a token count in little room. One decimal below ten thousand, as long as it does not round up to it. */
export const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 9950 ? 0 : 1)}k` : String(n));
