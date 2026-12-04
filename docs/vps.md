# Развёртывание на VPS

Публичный стенд работает на отдельном сервере в Москве (VDSina, тариф Standard: 4 vCPU, 8 ГБ памяти, 150 ГБ диска, Ubuntu 24.04). Контейнер Caddy принимает запросы на портах 80 и 443, получает и продлевает сертификат Let's Encrypt и передаёт запросы контейнеру `web` стенда. Конфигурация лежит в `compose.vps.yml`, `docker/caddy/Caddyfile` и `docker/web/nginx.vps.conf`, образы API и интерфейса берутся из реестра `ghcr.io/theducklet`.

## Ресурсы

| Контейнер | Лимит памяти | Лимит CPU | Назначение |
| --- | --- | --- | --- |
| `api` | 5 ГБ | 3,0 | FastAPI, расчёт карты при старте, прогрев шести городов |
| `web` | 128 МБ | 0,5 | nginx, сайт, ограничение частоты запросов |
| `tiles` | 256 МБ | 0,5 | тайлы подложки PMTiles |
| `caddy` | 128 МБ | 0,5 | HTTPS и переадресация с HTTP |

На сервере остаётся около 2,5 ГБ памяти для системы и файл подкачки 2 ГБ. Полный пересчёт карты по шести городам и восьми нишам при первом старте занимает около 8 минут, если архив данных содержит устаревшие расчёты. Архив из `geostart.release package` содержит свежие расчёты, и старт занимает около минуты.

## Сеть и безопасность

| Что | Как устроено |
| --- | --- |
| порты | наружу открыты 22, 80 и 443 (брандмауэр ufw), порт `web` 8081 слушает только `127.0.0.1` для проверок выкладки |
| вход на сервер | только по ключу SSH, вход по паролю выключен, работа идёт под пользователем `geostart` без sudo |
| HTTPS | Caddy, сертификат Let's Encrypt, HSTS, переадресация HTTP на HTTPS |
| адрес клиента | Caddy передаёт его в `X-Forwarded-For`, nginx доверяет заголовку только от адресов сетей Docker |
| частота запросов | с одного адреса не больше 2 отчётов в секунду с запасом 20 и 10 остальных запросов API в секунду с запасом 60, сверх нормы ответ 429 |
| вход в сервис | гость видит карту и отчёт без входа, проверка бизнес-плана и журналы требуют входа через заглушку `/idp`, подробности в [auth.md](auth.md) |
| обновления системы | unattended-upgrades ставит обновления безопасности Ubuntu |

Ключи SSH, токен реестра и секреты `.env` в репозиторий и в чат не попадают.

## Первый запуск

1. Сервер заказывается с образом Ubuntu 24.04 и публичным ключом SSH капитана. A-запись домена указывает на IP сервера.
2. На компьютере капитана из корня клона собирается комплект файлов и копируется на сервер вместе с архивом данных:

```
git archive -o geostart-vps.tar HEAD compose.vps.yml docker/caddy docker/web/nginx.vps.conf scripts/deploy_stand.sh scripts/setup_vps.sh scripts/check_stand.py .env.vps.example
scp geostart-vps.tar geostart_data_<версия>.zip geostart_data_<версия>.zip.sha256 root@<IP>:/root/
```

3. Под root выполняется первичная настройка:

```
mkdir -p /root/geostart && tar -xf /root/geostart-vps.tar -C /root/geostart
bash /root/geostart/scripts/setup_vps.sh
cp /root/geostart-vps.tar /root/geostart_data_* /home/geostart/
chown geostart:geostart /home/geostart/geostart-vps.tar /home/geostart/geostart_data_*
```

Скрипт обновляет систему, ставит Docker, создаёт пользователя `geostart` с ключами root, добавляет подкачку, включает брандмауэр и выключает вход по паролю. Дальше работа идёт под `geostart` (`ssh geostart@<IP>`).

4. Под `geostart` раскладывается комплект и задаются настройки:

```
cd ~/geostart && tar -xf ~/geostart-vps.tar
cp .env.vps.example .env
nano .env
```

В `.env` заполняются `GEOSTART_DOMAIN` (домен без https://), `GEOSTART_ACME_EMAIL` (почта для Let's Encrypt), `GEOSTART_UID` и `GEOSTART_GID` (вывод `id -u` и `id -g`). Остальные строки `.env.vps.example` включают вход OIDC с заглушкой и гостевой доступ. Общий `.env.example` для сервера не подходит, в нём значения для разработки с выключенным входом, которые перекрывают настройки `compose.vps.yml`.

5. Вход в реестр выполняется один раз токеном GitHub с правом `read:packages`, токен создаёт и вводит капитан:

```
docker login ghcr.io -u <логин GitHub>
```

6. Выкладка:

```
bash scripts/deploy_stand.sh --tag sha-<коммит> --data ~/geostart_data_<версия>.zip
```

Тег `sha-<первые 7 знаков коммита main>` надёжнее тега `main`: 4 декабря тег `main` в реестре указывал на удалённый индекс образа после шага `prune`, и загрузка по нему не проходила. С PR #74 образы публикуются без attestation, и тег `main` снова пригоден после следующих сборок. После выкладки по тегу `sha-` его стоит записать в `GEOSTART_API_IMAGE` и `GEOSTART_WEB_IMAGE` в `.env`, чтобы ручной `docker compose up` запускал те же образы.

## Проверка

| Команда | Ожидаемый результат |
| --- | --- |
| `docker compose -f compose.vps.yml ps` | `api` и `web` в состоянии `healthy`, `tiles` и `caddy` в состоянии `running` |
| `curl -s https://<домен>/api/v1/health` | `{"status":"ok",...}` |
| `curl -s https://<домен>/api/auth/me` | роль `guest` |
| `curl -sI http://<домен>/` | `308` и переадресация на https |
| `python3 scripts/check_stand.py --url https://<домен>` | четыре строки `OK` |
| `docker stats --no-stream` | `api` до 5 ГБ |
| `sudo ufw status` | открыты только 22, 80, 443 |

Если сертификат не выпускается, причину покажет `docker compose -f compose.vps.yml logs caddy`. Обычно это A-запись домена, которая ещё не указывает на сервер.

## Часовая проверка доступности

Workflow `Public stand health` запускает `scripts/check_stand.py` каждый час, если в репозитории задана переменная `GEOSTART_PUBLIC_URL` (Settings → Secrets and variables → Actions → Variables). Значение – полный адрес стенда, например `https://<домен>`.

## Обновление и остановка

Обновление после слияния в `main` выполняется одной командой:

```
bash scripts/deploy_stand.sh --tag main
```

С новым архивом данных добавляется `--data ~/geostart_data_<версия>.zip`. Скрипт загружает образы, сверяет и распаковывает данные, перезапускает стенд, проверяет страницу, API, подложку, вход и HTTPS и при ошибке возвращает прежнюю версию.

Скрипт ждёт готовности контейнеров до 900 секунд, значение меняется переменной `GEOSTART_WAIT_SECONDS`. Если параметры ниш в образе новее рассчитанной карты, API перед запуском пересчитывает все города и ниши, на сервере 4 vCPU это 5-8 минут.

Файлы комплекта на сервере не обновляются вместе с образами. Если в `main` изменились `scripts/deploy_stand.sh` или `compose.vps.yml`, перед выкладкой они скачиваются из репозитория:

```
for file in scripts/deploy_stand.sh compose.vps.yml; do curl -fsSL "https://raw.githubusercontent.com/TheDucklet/SimplyLovely_hack/main/$file" -o "$file"; done
```

Остановка стенда:

```
docker compose -f compose.vps.yml down
```

## Оплата сервера

VDSina списывает 80 ₽ в сутки с баланса, оплата вперёд. При нулевом балансе сервер останавливается сразу, данные хранятся 24 часа и могут быть удалены в течение 5 дней (оферта, п. 3.10). Баланс держится положительным до окончания финала, остаток средств не возвращается. На сервере не ставятся VPN и средства обхода блокировок, за блокировку IP по такой причине оферта предусматривает штраф 3000 ₽ (п. 5.7).
