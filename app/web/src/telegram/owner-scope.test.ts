import { describe, expect, it } from "vitest";
import {
  computeOwnerScope,
  createTelegramContext,
  type TelegramHost,
} from "./adapter";

function initDataFor(userId: number | string, extra = ""): string {
  const user = encodeURIComponent(
    JSON.stringify({ id: userId, first_name: "Тест", username: "test_user" }),
  );
  return `query_id=AAE&user=${user}&auth_date=1700000000&hash=deadbeef${extra}`;
}

const webAppHost = (webApp: Record<string, unknown>): TelegramHost =>
  ({ Telegram: { WebApp: webApp } }) as TelegramHost;

describe("ownerScope: отпечаток владельца из адаптера Telegram", () => {
  it("стабилен, непрозрачен и не содержит сырых идентификаторов", () => {
    const initData = initDataFor(987654321);
    const first = computeOwnerScope(initData);
    const second = computeOwnerScope(initData);

    expect(first).not.toBeNull();
    expect(first).toBe(second);
    expect(first).toMatch(/^v1-[0-9a-f]{16}$/u);
    expect(first).not.toContain("987654321");
    expect(first).not.toContain("test_user");
    expect(first).not.toContain("query_id");
    expect(first).not.toContain("deadbeef");
    // Числовой и строковый id одного пользователя дают один отпечаток.
    expect(computeOwnerScope(initDataFor("987654321"))).toBe(first);
  });

  it("различает пользователей и ботов", () => {
    const userA = computeOwnerScope(initDataFor(101));
    const userB = computeOwnerScope(initDataFor(202));
    expect(userA).not.toBeNull();
    expect(userB).not.toBeNull();
    expect(userA).not.toBe(userB);

    const defaultBot = computeOwnerScope(initDataFor(101));
    const namedBot = computeOwnerScope(initDataFor(101), "another_bot");
    expect(namedBot).not.toBeNull();
    expect(namedBot).not.toBe(defaultBot);

    const botField = computeOwnerScope(`${initDataFor(101)}&bot_id=777`);
    expect(botField).not.toBeNull();
    expect(botField).not.toBe(defaultBot);
    expect(computeOwnerScope(initDataFor(101), "777")).not.toBe(defaultBot);
  });

  it("возвращает null без идентификатора пользователя Telegram", () => {
    expect(computeOwnerScope("")).toBeNull();
    expect(computeOwnerScope("query_id=AAE&auth_date=1700000000&hash=deadbeef")).toBeNull();
    expect(computeOwnerScope("user=%7B%22first_name%22%3A%22Test%22%7D")).toBeNull();
    expect(computeOwnerScope("user=not-json")).toBeNull();
    expect(
      computeOwnerScope(
        `user=${encodeURIComponent(JSON.stringify({ id: "" }))}&hash=deadbeef`,
      ),
    ).toBeNull();
  });
});

describe("ownerScope в TelegramContext", () => {
  it("WebApp: ownerScope вычисляется из initData, а без него равен null", () => {
    const initData = initDataFor(555);
    const context = createTelegramContext(
      webAppHost({
        initData,
        themeParams: { bg_color: "#ffffff" },
        safeAreaInset: { top: 47, bottom: 34, left: -5 },
        BackButton: {},
        ready: () => undefined,
        expand: () => undefined,
        openTelegramLink: () => undefined,
        close: () => undefined,
      }),
    );
    expect(context.ownerScope).toBe(computeOwnerScope(initData));
    expect(context.ownerScope).not.toContain("555");

    const withoutUser = createTelegramContext(
      webAppHost({ initData: "auth_date=1700000000&hash=deadbeef" }),
    );
    expect(withoutUser.ownerScope).toBeNull();

    const stub = createTelegramContext({});
    expect(stub.ownerScope).toBeNull();
  });

  it("нативный мост передаёт свой botId и initData в тот же отпечаток", () => {
    const initData = initDataFor(777);
    const bridge = createTelegramContext({
      __SOFIA_NATIVE__: {
        initData,
        botId: 42,
        safeArea: { top: 20 },
      },
    });
    expect(bridge.ownerScope).toBe(computeOwnerScope(initData, 42));
    expect(bridge.ownerScope).not.toBe(computeOwnerScope(initData));

    const byUsername = createTelegramContext({
      __SOFIA_NATIVE__: { initData, botUsername: "sofia_native_bot" },
    });
    expect(byUsername.ownerScope).toBe(
      computeOwnerScope(initData, "sofia_native_bot"),
    );
  });
});
