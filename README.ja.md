# Σ0 参照実装 v0.1

[English README](README.md)

AIネイティブ・プログラム言語の**生成表記層**（AIが書く側の記法）の参照実装。
Python製、依存なし。

設計の背景と合意事項は [../discussion_log.md](../discussion_log.md)、
記法のトークン効率の実測は [../phase1_token_measurement.md](../phase1_token_measurement.md) を参照。

原則:「対話の入り口は自然言語、合意と承認の基準点は構造化仕様、
実行コード層はAI生成表記とCPU最適形式に分離」。
この実装はそのうち **AI生成表記（Σ0）→ 型・効果検査 → 実行** の部分。
CPU最適形式（ポータブルIR＋ターゲット別最適化）へのコンパイルは次段階。

## 実行方法

```sh
cd impl
python3 -m sigma0 check examples/fib.s0   # 型・効果検査のみ
python3 -m sigma0 run   examples/fib.s0   # 検査してから実行
python3 -m unittest discover -s tests -v  # テスト（28件）
```

オプション: `--allow io.out,io.fs.read`（許可する効果、既定は `io.out` のみ）、
`--fuel N`（実行ステップ上限、既定 1,000,000）。
`pip install .` すれば `sigma0` コマンドも使える。

## 記法サマリ

識別子は **ASCII が正式形**（Phase 1 実測: Python比トークン -27%。
日本語識別子と日本語の組み込み名は互換エイリアスとして受け付ける）。

| 記法 | 意味 |
|---|---|
| `name ≔ expr` | 定義 |
| `name : 型 !効果 ≔ expr` | 型・効果シグネチャ付き定義 |
| `λx y. expr` | 関数（複数引数は空白区切り） |
| `f(a, b)` | 呼び出し |
| `cond ? A : B` | 条件 |
| `▷1, 2, 3▽` | リスト |
| `xs[i]` / `s[i]` | 添字（0始まり、負は末尾から） |
| `{name: "Taro", age: 25}` / `u.name` | レコードとフィールド参照 |
| `{"k": 1}` / `{}` | マップ / 空マップ |
| `✓v` / `✗"reason"` | Result の成功 / 失敗（例外は無い） |
| `expr ≫ λa. cont` | Result 伝播（失敗時は右辺を評価せずそのまま伝播） |
| `value ▸ f` / `value ▸ f(a)` | パイプ（後者は `f(value, a)`） |
| `< > = ≤ ≥ ≠`、`∧ ∨ ¬`、`+ - * / %` | 比較・論理・算術（`/` は整数除算） |
| `true` / `false`、`# コメント` | 真偽値、コメント |

文は改行区切り。括弧・リスト・レコードの中では改行できる。

### 型と効果

型: `Int` / `Str` / `Bool` / `Unit` / `List<T>` / `Map<K,V>` /
`Result<T,E>` / レコード型 `{name: Str, age: Int}` /
関数型 `Int→Str`・`(Int,Int)→Int` / 型変数（小文字1文字）。
複数引数のシグネチャはカリー化形 `Int→Int→Int` やカンマ形
`Int, Int → Int` でも書け、いずれも同じ2引数関数を表す
（呼び出しは常に `f(a, b)`）。括弧付き `(Int→Int)→Int` は
高階関数型のまま。

効果タグ: `pure` / `io.out` / `io.fs.read` / `io.fs.write` / `io.net` /
`io.rand` / `io.clock` / `io.db` / `state`。

```sigma0
fib : Int→Result<Int,Str> !pure ≔ λn. n<0 ? ✗"neg" : n<2 ? ✓n : fib(n-1) ≫ λa. fib(n-2) ≫ λb. ✓(a+b)
show(fib(10))
```

- 型推論（単一化）があるため、シグネチャ無しの定義も検査できる。
  シグネチャがある場合は推論結果との一致と、**本文の効果が宣言効果の
  部分集合であること**を要求する（宣言外効果は検査で拒否）。
- 実行時にも効果ゲートがある。`read`（`io.fs.read`）は
  `--allow io.fs.read` を付けない限り実行時に拒否される。
- エラーは位置（行:列）付き。診断言語は既定で英語、`--lang ja` で日本語。

### 組み込み関数

`show(x)`（`io.out`）、`range(a, b)`（両端含む）、`map(f, xs)`、
`filter(p, xs)`、`fold(f, init, xs)`、`sum(xs)`、`str(x)`、
`split(s, sep)`、`chars(s)`（1文字ずつのリスト）、`join(xs, sep)`、
`get(d, k, default)`、`put(d, k, v)`（不変、複製を返す）、
`keys(d)`、`len(xs)`（リスト・文字列）、`sort(xs)`（昇順）、
`reverse(xs)`、`contains(xs, x)`（リスト所属・部分文字列）、
`append(xs, x)`（不変、新リストを返す）、`abs(n)`、
`read(path)`（`io.fs.read`、`Result<Str,Str>`）、
`write(path, s)`（`io.fs.write`、`Result<Unit,Str>`）。

添字 `xs[i]` はリストと文字列に使える（文字列は1文字の文字列を返す）。
範囲外の添字は0除算と同様、位置付きの実行時エラーになる
（`Result` は返さない。仕様準拠の生成コードの直接値の形を保つため。
`Result` 化するかは未決定）。

表示形式は決定的: `✓55`、`✗"neg"`、`▷1, 2▽`、
`{name: "Taro", age: 25}`、`{"cat": 2, "the": 3}`（マップはキー順）。
トップレベルの式の値は、`Unit` と「Unit のリスト」を除き表示される。

## v0.1 の判断点（README明記の約束分）

1. **シグネチャ構文を新設**した。Phase 1 サンプルには型・効果注釈が無く、
   合意事項（明示性: 型・効果・契約）には注釈形式が必要なため、
   `name : 型 !効果 ≔ 本体` とした。効果省略時は `pure`。
2. **ASCII識別子を正式形**とし、日本語識別子・日本語組み込み名
   （表示・範囲・写す等）は互換エイリアスとして受理する。
   Phase 1 の原サンプル5本はそのまま実行できる。
3. **ループ構文は無い**。反復は `range`/`map`/`filter`/`fold` と構造再帰。
   有界実行は fuel（ステップ上限）で担保する。
4. **高階関数の効果は保守的に扱う**。`map`/`filter`/`fold` は関数引数の
   効果を正確に伝播するが、ユーザー定義関数へ渡す関数の効果は呼び出し
   位置で加算し、効果不明の関数呼び出しは `unknown` として `pure` 宣言内
   では拒否する（効果変数の本格導入は次段階）。
5. **レコード型は行多相の簡易版**（フィールドのマージで単一化）。
   余分なフィールドを持つレコードを渡しても通る。
6. `+` は Int/Str/List、`/` は整数除算、0除算は実行時エラー
   （Result 化は未定）。並行・FFI・パターンマッチ網羅性は対象外。

## 構成

```
impl/
  sigma0/
    lexer.py    字句解析
    parser.py   構文解析（AST）
    checker.py  型・効果検査（推論＋宣言照合）
    interp.py   インタプリタ（Result伝播、fuel、効果ゲート）
    cli.py      run / check
  examples/     fib / fizzbuzz / list / record / wordfreq（ASCII正式形）
  tests/        unittest 28件
```

## 次に必要なもの

- **CPU最適形式へのコンパイル**: Σ0 AST → ポータブルIR（Wasm的）→
  ターゲット別バックエンド。決定論的ビルド（同一入力→同一ハッシュ）。
- **証明付きコード（PCC）**: 生成表記→IR の変換境界に証明生成・検査。
- **provenance map**: 構造化仕様の条項 ↔ Σ0ノード ↔ IR命令の対応表。
- **構造化仕様層**: 人の言葉 → 契約・入出力例・禁止事項・許可効果。
- **Phase 2 実測**: 生成精度（Pass@1・修復回数）を含む総コスト測定。
  この実装のチェッカが修復ループの検証器になる。
- 言語名の確定（Vora / Zelix 候補、重複確認が必須）。Σ0 は仮称。
