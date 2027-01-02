#!/usr/bin/env bash
# 每 15 分鐘抓一次官網，內容有變才提交。由 .github/workflows/usj-shows.yml 執行。
set -u
INTERVAL=${INTERVAL:-900}            # 幾秒抓一次
MAX_RUN=${MAX_RUN:-19800}            # 這個工作最多跑幾秒（5.5 小時），之後交棒
OPEN=7; CLOSE=23                     # 日本時間幾點到幾點
START=$(date +%s)
jst() { TZ=Asia/Tokyo date "+$1"; }
git config user.name "usj-bot"
git config user.email "usj-bot@users.noreply.github.com"

fetch_once() {
  echo "::group::$(jst '%m/%d %H:%M') 抓取"
  node scripts/fetch-shows.mjs --out shows.json || echo "::warning::這次沒抓到，下一輪再試"
  if [ -n "$(git status --porcelain shows.json)" ]; then
    git add shows.json && git commit -qm "update shows.json"
    git pull -q --rebase origin main && git push -q origin HEAD:main && echo "已更新" || echo "::warning::上傳失敗，下一輪再試"
  else
    echo "shows.json 沒有變動"
  fi
  echo "::endgroup::"
}

fetch_once
H=$((10#$(jst %H)))
if [ "$H" -ge "$CLOSE" ] || [ "$H" -lt 2 ]; then echo "園區已關，今天結束"; exit 0; fi
if [ "$H" -lt "$OPEN" ]; then
  WAIT=$(( $(TZ=Asia/Tokyo date -d "$(jst %F) 0$OPEN:00" +%s) - $(date +%s) ))
  echo "還沒到 $OPEN:00，先等 $((WAIT / 60)) 分鐘"; [ "$WAIT" -gt 0 ] && sleep "$WAIT"
  fetch_once
fi
while :; do
  if [ $(( $(date +%s) - START + INTERVAL )) -gt "$MAX_RUN" ]; then
    echo "快到時限，啟動下一個工作接手"
    gh api -X POST "repos/$GITHUB_REPOSITORY/actions/workflows/usj-shows.yml/dispatches" -f ref=main && exit 0
    echo "::warning::交棒失敗，等下一次排程"; exit 0
  fi
  sleep "$INTERVAL"
  [ $((10#$(jst %H))) -ge "$CLOSE" ] && { echo "園區已關，今天結束"; exit 0; }
  fetch_once
done
