/** Mapping between a page's display space (points, top-left origin) and client pixels. */

export interface PageFrame {
  /** Client coordinates of the page slot's centre. */
  center: [number, number];
  /** Page size in display points (before view rotation). */
  size: [number, number];
  /** CSS px per point. */
  scale: number;
  /** View rotation, degrees clockwise: 0 / 90 / 180 / 270. */
  rotation: number;
}

function trig(rotation: number): [number, number] {
  const rad = (rotation * Math.PI) / 180;
  return [Math.round(Math.cos(rad)), Math.round(Math.sin(rad))];
}

export function displayToClient(f: PageFrame, p: [number, number]): [number, number] {
  const [cos, sin] = trig(f.rotation);
  const lx = (p[0] - f.size[0] / 2) * f.scale;
  const ly = (p[1] - f.size[1] / 2) * f.scale;
  return [f.center[0] + lx * cos - ly * sin, f.center[1] + lx * sin + ly * cos];
}

export function clientToDisplay(f: PageFrame, x: number, y: number): [number, number] {
  const [cos, sin] = trig(f.rotation);
  const dx = x - f.center[0];
  const dy = y - f.center[1];
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  return [lx / f.scale + f.size[0] / 2, ly / f.scale + f.size[1] / 2];
}
