import test from "node:test";
import assert from "node:assert/strict";
import { TELEGRAM_REPLY_KEYBOARD } from "../src/telegram-keyboard.js";

test("persistent Telegram keyboard keeps the main actions easy to find", () => {
  const labels = TELEGRAM_REPLY_KEYBOARD.keyboard.flat().map(button => button.text);
  for (const expected of [
    "Что посмотреть?", "Фильм на вечер", "Посоветуй сериал",
    "Музыка сегодня", "Русская музыка", "Зарубежная музыка", "Кино сегодня", "Рок афиша Ростов",
    "Топ 10", "Новости Ростова", "Всё", "Персональные рекомендации",
    "Мой музыкальный профиль", "Подключить Spotify", "Включи музыку",
    "Найти на Ozon", "Сравнить цены", "Мои купоны"
  ]) assert.ok(labels.includes(expected), "Missing keyboard button: " + expected);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.keyboard.length, 6);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.is_persistent, true);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.resize_keyboard, true);
  assert.equal(TELEGRAM_REPLY_KEYBOARD.one_time_keyboard, false);
});

test("advanced music controls remain available through typed commands", () => {
  const labels = TELEGRAM_REPLY_KEYBOARD.keyboard.flat().map(button => button.text);
  for (const advanced of ["Ещё", "Похожее на Gojira", "Пауза", "Следующий трек", "Громче", "Тише"]) {
    assert.equal(labels.includes(advanced), false, "Advanced action should not clutter the main keyboard: " + advanced);
  }
  assert.match(TELEGRAM_REPLY_KEYBOARD.input_field_placeholder, /напиши запрос/);
});
