# Нагрузочный тест ГеоСтарта

Тест измеряет один процесс Uvicorn на данных шести городов. Locust создаёт смесь из 50% запросов отчёта, 30% запросов финансовой модели, 15% запросов карты и 5% запросов поиска. Семь базовых ниш выбираются равновероятно. Сценарий использует выборку до 128 адресов из каждой витрины, порядок и генераторы пользователей задаются числом 2026.

## Запуск

Распакуйте архив данных команды, включая подложку, в корень репозитория и выполните `uv sync`. Для первого запуска используйте PowerShell из корня репозитория.

```powershell
$env:GEOSTART_AUTH_MODE = 'off'
docker compose -f compose.demo.yml up -d --build --wait
docker compose -f compose.demo.yml -f tests/load/compose.load.yml up -d --wait --wait-timeout 950
$api = docker compose -f compose.demo.yml -f tests/load/compose.load.yml ps -q api
```

Если Compose вернул `unhealthy`, откройте `docker compose -f compose.demo.yml logs -f api`. После строки `Application startup complete` завершите просмотр логов и повторите `up -d --wait` без `--build`. Дополнительный файл Compose публикует порт API 18000 на loopback и отключает вход. Nginx из локальной схемы в замере не участвует.

Если порт интерфейса 8080 занят, перед запуском задайте, например, `$env:GEOSTART_DEMO_PORT = '18080'`. Для измерений достаточно сервиса `api`, его можно указать в конце команды `up`. При исчерпанном пуле подсетей Docker добавьте локальный файл Compose со свободной подсетью к каждой команде Compose.

Все пять ступеней запускаются одной командой.

```powershell
uv run python tests/load/run.py --container $api --output .team/out/p2/default
```

Для второго профиля установите ограничение на тот же контейнер, перезапустите его и проверьте готовность API перед тестом.

```powershell
docker update --cpus 2 --memory 4g --memory-swap 4g $api
docker restart $api
docker compose -f compose.demo.yml -f tests/load/compose.load.yml up -d --wait --wait-timeout 950
uv run python tests/load/run.py --container $api --output .team/out/p2/limited
```

Чтобы измерить рост памяти при первом запросе к каждой паре город-ниша, создайте новый процесс API без прогрева.

```powershell
$env:GEOSTART_LOAD_WARMUP = 'false'
docker compose -f compose.demo.yml -f tests/load/compose.load.yml up -d --force-recreate --wait --wait-timeout 950 api
$api = docker compose -f compose.demo.yml -f tests/load/compose.load.yml ps -q api
uv run python tests/load/run.py --container $api --cold-memory --output .team/out/p2/memory
Remove-Item Env:GEOSTART_LOAD_WARMUP
docker compose -f compose.demo.yml up -d --wait --wait-timeout 950
```

Для оценки памяти одного города без влияния предыдущих городов перезапустите контейнер с отключённым прогревом перед каждым измерением. Задайте код города через `--cold-city moscow` и отдельный каталог `--output` для каждого запуска.

Для короткой проверки добавьте `--users 1 --seconds 10`. Через `--target` можно задать другой адрес того же локального API. Каждая ступень сохраняет таблицы запросов, ошибок и исключений Locust, окно измерения и RSS процесса API. Порядок анализа описан в [расчёте ресурсов](../../docs/scaling.md).
