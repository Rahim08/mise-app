-- =============================================================================
-- Объединение названий в отчёте «Расходы за месяц» (2026-12-25).
--   «Коля» и «Николай» отчёт объединяет сам. Здесь хранятся решения людей:
--     alias_key → target_key   «Артем» и «Артемий» — один человек
--     alias_key = target_key   «это разные», не объединять и больше не спрашивать
--   Это только вид отчёта: сами расходы, инкассации и зарплаты не меняются.
--
--   Пишет только /api/analytics/spending (service-role). Без таблицы отчёт работает,
--   но кнопки «Объединить/Разделить» скрыты, поэтому порядок с деплоем не важен.
--   Откат: DROP TABLE spend_aliases;
-- =============================================================================

CREATE TABLE IF NOT EXISTS spend_aliases (
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  alias_key text NOT NULL CHECK (length(alias_key) BETWEEN 1 AND 200),
  target_key text NOT NULL CHECK (length(target_key) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, alias_key)
);

-- RLS без политик: доступ только с сервера, как у остальных денежных таблиц.
ALTER TABLE spend_aliases ENABLE ROW LEVEL SECURITY;
