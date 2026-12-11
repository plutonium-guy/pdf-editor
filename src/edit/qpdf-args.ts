/** qpdf command lines for the document tools (pure, unit-tested). */
export interface Protection {
  userPassword: string;
  /** Empty: the open password when nothing is restricted, otherwise a random one (nobody
   * can lift the restrictions, which is what restricting means). */
  ownerPassword: string;
  print: boolean;
  copy: boolean;
  edit: boolean;
  forms: boolean;
  annotate: boolean;
}

export const compressArgs = (): string[] => ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9'];

function randomPassword(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function protectArgs(p: Protection): string[] {
  const yn = (b: boolean) => (b ? 'y' : 'n');
  const restricted = !(p.print && p.copy && p.edit && p.forms && p.annotate);
  // Opening with the owner password grants every right, so restrictions are only real
  // when the owner password differs from the open password.
  const owner = p.ownerPassword || (restricted ? randomPassword() : p.userPassword);
  return [
    '--encrypt', p.userPassword, owner, '256',
    `--print=${p.print ? 'full' : 'none'}`,
    `--extract=${yn(p.copy)}`,
    `--modify=${p.edit ? 'all' : 'none'}`,
    `--form=${yn(p.forms)}`,
    `--annotate=${yn(p.annotate)}`,
    '--',
  ];
}

export const unlockArgs = (password: string): string[] => [`--password=${password}`, '--decrypt'];
