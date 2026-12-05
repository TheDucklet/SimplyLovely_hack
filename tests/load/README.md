# Нагрузочный тест ГеоСтарта

Locust измеряет один процесс Uvicorn через локальный порт, минуя Nginx. Смесь состоит из 50% запросов отчёта, 30% запросов финансовой модели, 15% запросов карты и 5% запросов поиска. Для каждого города выбирается до 128 адресов из витрины. Начальное число генератора – 2026.

| Параметр `--traffic` | Нагрузка |
| --- | --- |
| `pilot` | Москва и кофейни. Проверка маршрутов загружает контекст, затем запросы идут по выбранным адресам этой пары. |
| `worst-case` | Равномерная смесь 42 пар из шести городов и семи ниш. При штатном кэше на четыре пары имитирует частое вытеснение контекстов. Значение по умолчанию. |

## Запуск локального API

Подготовьте `uv sync` и распакованный архив данных. Для сверки с отчётом используйте `geostart_data_2026-12-04.b3901254.zip`. Укажите путь к каталогу `data` архива в `GEOSTART_DATA_DIR`. Убедитесь, что порт 18000 свободен.

```powershell
docker build --tag geostart-load:local --file docker/api/Dockerfile .
$data = (Resolve-Path $env:GEOSTART_DATA_DIR).Path
$api = docker run -d --name geostart-load-pilot --cpus 1 --memory 4g --memory-swap 4g `
  --publish '127.0.0.1:18000:8000' --mount "type=bind,source=$data,target=/app/data,readonly" `
  -e GEOSTART_AUTH_MODE=off -e GEOSTART_WARMUP=false -e GEOSTART_EXPLANATIONS=false `
  --entrypoint uvicorn geostart-load:local geostart.api.main:app --host 0.0.0.0 --port 8000 `
  --workers 1 --no-access-log
```

Дождитесь `Application startup complete` в логах до запуска Locust. Образ читает готовые карты архива. Для проверки старта с пересчётом карты используйте [инструкцию демонстрационного стенда](../../docs/demo.md).

## Прогон профиля

```powershell
uv run python tests/load/run.py --container $api --traffic pilot --output .team/out/p2/pilot
```

Команда выполняет ступени 1, 5, 10, 20 и 40 пользователей по 120 секунд. Для худшего случая запустите свежий контейнер с тем же лимитом и замените `--traffic pilot` на `--traffic worst-case`, а путь результата на `.team/out/p2/worst-case`. Для короткой проверки параметров используйте `--users 1 --seconds 10`. Каждая ступень записывает исходные CSV Locust, окно измерения и RSS процесса.

Для прогона с кэшем на 42 пары сделайте локальную копию `src/geostart/model/service.py`. В ней измените только `maxsize` над `cached_context` с 4 на 42. Смонтируйте копию в свежий контейнер на `/app/src/geostart/model/service.py` в режиме чтения. Для этого прогона использован лимит памяти 6 ГиБ. Запустите тот же равномерный трафик с предварительной последовательной загрузкой всех пар.

```powershell
uv run python tests/load/run.py --container $api --traffic worst-case --prime-all --output .team/out/p2/cache42
```

Параметр `--prime-all` сохраняет RSS на старте и после первого отчёта каждой пары в `cold_rss.csv`, затем выполняет ступени нагрузки. При штатном кэше этот параметр не удержит 42 контекста одновременно. Для замера только памяти на свежем API можно передать `--cold-memory` или `--cold-city moscow`. Подробности расчёта приведены в [документе о масштабировании](../../docs/scaling.md).
