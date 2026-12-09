import test from "node:test";
import assert from "node:assert/strict";
import { TELEGRAM_REPLY_KEYBOARD } from "../src/telegram-keyboard.js";

test("persistent Telegram reply keyboard contains the full Russian command set", () => {
  const labels = TELEGRAM_REPLY_KEYBOARD.keyboard.flat().map(button => button.text);
  for (const expected of [
    "Музыка сегодня", "Кино сегодня", "Рок афиша Ростов", "Топ 10",
    "Новости Ростова", "Всё", "Что посмотреть?", "Фильм на вечер",
    "Посоветуй сериал", "Подключить Spotify", "Включи музыку",
    "Включи Gojira", "Мой музыкальный профиль", "Персональные рекомендации",
    "Ещё", "Похожее на Gojira", "Жанр progressive metal",
    "Что играет сейчас", "Пауза", "Следующий трек", "Громче", "Тише", "Найти на Ozon"
  ]) assert.ok(labels.includes(expected), "Missing keyboard button: " + expected);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.is_persistent, true);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.resize_keyboard, true);
});
