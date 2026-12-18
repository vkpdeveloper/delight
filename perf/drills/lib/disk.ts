// A small disk image the full-disk drill can fill, made and removed with
// hdiutil inside the drill. Nothing outside the drill's folder changes.

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { run, sh } from "./util.ts";

export function hdiutilAvailable(): boolean {
  return process.platform === "darwin" && sh(["which", "hdiutil"]) !== "";
}

export class DiskImage {
  readonly image: string;
  readonly mount: string;
  private attached = false;
  private fillers: string[] = [];

  constructor(
    dir: string,
    readonly sizeMb: number,
  ) {
    this.image = join(dir, "drill-disk.dmg");
    this.mount = join(dir, "mnt");
  }

  /** Creates an HFS+ image of `sizeMb` and mounts it, hidden from Finder. */
  attach(): void {
    mkdirSync(this.mount, { recursive: true });
    run([
      "hdiutil",
      "create",
      "-quiet",
      "-ov",
      "-size",
      `${this.sizeMb}m`,
      "-fs",
      "HFS+",
      "-volname",
      "DelightDrill",
      "-type",
      "UDIF",
      "-layout",
      "NONE",
      this.image,
    ]);
    run([
      "hdiutil",
      "attach",
      "-quiet",
      "-nobrowse",
      "-noverify",
      "-noautoopen",
      "-owners",
      "on",
      "-mountpoint",
      this.mount,
      this.image,
    ]);
    this.attached = true;
  }

  /** Unmounts the image and deletes it. */
  detach(): void {
    if (this.attached) {
      const detached = Bun.spawnSync({
        cmd: ["hdiutil", "detach", "-quiet", this.mount],
      });
      if (detached.exitCode !== 0) {
        Bun.spawnSync({
          cmd: ["hdiutil", "detach", "-quiet", "-force", this.mount],
        });
      }
      this.attached = false;
    }
    if (existsSync(this.image)) rmSync(this.image, { force: true });
  }

  /** Free bytes on the image, as `df` reports them. */
  free(): number {
    const out = sh(["df", "-k", this.mount]);
    const line = out.split("\n")[1] ?? "";
    const fields = line.trim().split(/\s+/);
    const available = Number(fields[3]);
    return Number.isFinite(available) ? available * 1024 : Number.NaN;
  }

  /**
   * Fills the image until a write fails with ENOSPC, then frees `slack`
   * bytes again, so exactly that much room is left.
   */
  fill(slack: number): number {
    const zeros = Buffer.alloc(1024 * 1024);
    let reserve = "";
    if (slack > 0) {
      reserve = join(this.mount, `drill-reserve-${this.fillers.length}`);
      const fd = openSync(reserve, "w");
      try {
        let left = slack;
        while (left > 0) {
          const n = writeSync(fd, zeros, 0, Math.min(left, zeros.length));
          left -= n;
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    const filler = join(this.mount, `drill-filler-${this.fillers.length}`);
    this.fillers.push(filler);
    const fd = openSync(filler, "w");
    try {
      for (const chunk of [1024 * 1024, 64 * 1024, 4096, 512]) {
        for (;;) {
          try {
            const n = writeSync(fd, zeros, 0, chunk);
            if (n < chunk) break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOSPC") break;
            throw error;
          }
        }
      }
      try {
        fsyncSync(fd);
      } catch {
        // A full disk may refuse the flush; the data is already allocated.
      }
    } finally {
      closeSync(fd);
    }
    if (reserve) unlinkSync(reserve);
    return this.free();
  }

  /** Deletes every filler, giving the space back. */
  unfill(): number {
    for (const filler of this.fillers) {
      if (existsSync(filler)) unlinkSync(filler);
    }
    this.fillers = [];
    return this.free();
  }
}
