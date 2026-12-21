import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIO_DURATION_MESSAGE,
  MAX_AUDIO_UPLOAD_DURATION_SEC,
  audioDurationHeaderSchema,
} from "../src/api/contracts.js";
import {
  MAX_VOICE_DURATION_SEC,
  isAudioUploadDurationAllowed,
  isVoiceDurationAllowed,
} from "../src/domain/audio.js";

describe("лимит длительности аудио (спека 011, T-003)", () => {
  it("домен и контракты согласованно допускают 1…3600 с", () => {
    expect(MAX_VOICE_DURATION_SEC).toBe(3600);
    expect(MAX_AUDIO_UPLOAD_DURATION_SEC).toBe(3600);

    for (const allowed of [1, 600, 3600]) {
      expect(isAudioUploadDurationAllowed(allowed), `TMA ${allowed}`).toBe(true);
      expect(audioDurationHeaderSchema.safeParse(String(allowed)).success).toBe(true);
    }
    for (const rejected of [0, -1, 3601, 1.5]) {
      expect(isAudioUploadDurationAllowed(rejected), `TMA ${rejected}`).toBe(false);
      expect(audioDurationHeaderSchema.safeParse(String(rejected)).success).toBe(false);
    }
    for (const rejected of ["abc", ""]) {
      expect(audioDurationHeaderSchema.safeParse(rejected).success).toBe(false);
    }

    // Голосовое сообщение по-прежнему допускает 0 с снизу и 3600 с сверху.
    for (const allowed of [0, 600, 3600]) {
      expect(isVoiceDurationAllowed(allowed), `voice ${allowed}`).toBe(true);
    }
    for (const rejected of [-1, 3601, Number.NaN]) {
      expect(isVoiceDurationAllowed(rejected), `voice ${rejected}`).toBe(false);
    }
    expect(audioDurationHeaderSchema.parse("600")).toBe(600);
    expect(audioDurationHeaderSchema.parse("3600")).toBe(3600);
    expect(audioDurationHeaderSchema.safeParse(undefined).success).toBe(false);
  });

  it("сообщение об ошибке не ссылается на «10 минут» и старый диапазон", () => {
    expect(AUDIO_DURATION_MESSAGE).toContain("3600");
    expect(AUDIO_DURATION_MESSAGE).not.toMatch(/10 минут/iu);
    expect(AUDIO_DURATION_MESSAGE).not.toMatch(/\b600\b/u);
    expect(audioDurationHeaderSchema.safeParse("3601").error?.issues[0]?.message).toBe(
      AUDIO_DURATION_MESSAGE,
    );
  });

  it("в серверном коде и контрактах нет текста «До 10 минут» и автостопа на 600 с", async () => {
    const root = join(process.cwd(), "src");
    const files: string[] = [];
    async function collect(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          // SQL-миграции — не серверный код, но и в них нет старых подсказок.
          await collect(path);
        } else if (entry.isFile() && /\.(?:ts|sql)$/u.test(entry.name)) {
          files.push(path);
        }
      }
    }
    await collect(root);

    const offenders: string[] = [];
    for (const file of files) {
      const text = await readFile(file, "utf8");
      if (/До 10 минут/u.test(text)) {
        offenders.push(`${file}: «До 10 минут»`);
      }
      if (/(?:autoStop|автостоп)[^\n]{0,40}600|600[^\n]{0,40}(?:autoStop|автостоп)/iu.test(text)) {
        offenders.push(`${file}: автостоп на 600 с`);
      }
    }
    expect(offenders).toEqual([]);
    expect(files.length).toBeGreaterThan(0);
  });
});
