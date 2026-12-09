export const TELEGRAM_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "Что посмотреть?" }, { text: "Фильм на вечер" }, { text: "Посоветуй сериал" }],
    [{ text: "Русская музыка" }, { text: "Зарубежная музыка" }, { text: "Музыка сегодня" }],
    [{ text: "Кино сегодня" }, { text: "Рок афиша Ростов" }, { text: "Топ 10" }],
    [{ text: "Новости Ростова" }, { text: "Всё" }, { text: "Персональные рекомендации" }],
    [{ text: "Мой музыкальный профиль" }, { text: "Подключить Spotify" }, { text: "Включи музыку" }],
    [{ text: "Найти на Ozon" }, { text: "Сравнить цены" }, { text: "Мои купоны" }]
  ],
  is_persistent: true,
  resize_keyboard: true,
  one_time_keyboard: false,
  input_field_placeholder: "Выбери раздел или напиши запрос"
};
