// Name and version of the browser by what it says of itself, for people to read and pass on.
// Never decide anything by it: whether a prototype runs depends on the proof alone (ADR-0052).
const KNOWN = [
  ['Edge', /\bEdg(?:A|iOS)?\/(\d+)/], ['Opera', /\bOPR\/(\d+)/], ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/], ['Safari', /\bVersion\/(\d+)[\d.]* .*Safari\//],
];

export function browserName(says = navigator.userAgent) {
  for (const [name, part] of KNOWN) {
    const found = part.exec(says);
    if (found) return `${name} ${found[1]}`;
  }
  return 'unknown browser';
}
