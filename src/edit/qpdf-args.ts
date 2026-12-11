/** qpdf command lines for the document tools (pure, unit-tested). */
export interface Protection {
  userPassword: string;
  /** Empty: same as the open password. */
  ownerPassword: string;
  print: boolean;
  copy: boolean;
  edit: boolean;
  forms: boolean;
  annotate: boolean;
}

export const compressArgs = (): string[] => ['--object-streams=generate', '--compress-streams=y', '--recompress-flate', '--compression-level=9'];

export function protectArgs(p: Protection): string[] {
  const yn = (b: boolean) => (b ? 'y' : 'n');
  return [
    '--encrypt', p.userPassword, p.ownerPassword || p.userPassword, '256',
    `--print=${p.print ? 'full' : 'none'}`,
    `--extract=${yn(p.copy)}`,
    `--modify=${p.edit ? 'all' : 'none'}`,
    `--form=${yn(p.forms)}`,
    `--annotate=${yn(p.annotate)}`,
    '--',
  ];
}

export const unlockArgs = (password: string): string[] => [`--password=${password}`, '--decrypt'];
