export class ProspectiveRefusal extends Error {
  constructor(readonly code: string) {
    super(`Prospective fixture refused: ${code}`);
    this.name = 'ProspectiveRefusal';
  }
}

export function deny(code: string): never {
  throw new ProspectiveRefusal(code);
}
