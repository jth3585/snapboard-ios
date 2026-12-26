#!/usr/bin/env bash
set -euo pipefail
XCODE=$(python3 - <<'PY'
import re
from pathlib import Path
found = [p for p in Path('/Applications').glob('Xcode_26*.app') if re.fullmatch(r'Xcode_26(\.\d+)*\.app', p.name)]
assert found, 'Xcode 26 not installed on this runner'
print(max(found, key=lambda p: tuple(map(int,re.findall(r'\d+',p.name)))))
PY
)
echo "DEVELOPER_DIR=$XCODE/Contents/Developer" >> "$GITHUB_ENV"
