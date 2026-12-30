# zenstack-api-slicing

[Qiita の設計記事](https://qiita.com/kitahide12123/items/ab237c015d3aa36d312b) に基づく ZenStack v3 CLI プラグインです。ZModel の `@@api` から [API Slicing](https://zenstack.dev/docs/orm/advanced/slicing) の許可リストを生成します。Node.js 24、ZenStack 3.10.5 で検証しています。

## 導入

ZenStack v3 プロジェクトで次のコマンドを実行します。

```sh
npm install zenstack-api-slicing
```

<details>
<summary>GitHub またはローカルのパッケージから導入する場合</summary>

利用先の ZenStack プロジェクトから GitHub を指定してインストールできます。Git と npm のビルドスクリプト実行が必要です。バージョンを固定するには `#main` を `#コミットSHA` に置き換えてください。

```sh
npm install "git+https://github.com/Kita12123/zenstack-api-slicing.git#main"
```

ビルド済みファイルを配布する場合は、このリポジトリで `npm ci && npm pack` を実行し、利用先で `npm install /path/to/zenstack-api-slicing-0.1.0.tgz` を実行します。

</details>

インストール後、次のように ZModel に登録します。

```zmodel
plugin apiSlicing {
    provider = "zenstack-api-slicing"
}

model Product {
    id Int @id
    @@api('all')
}

model Order {
    id Int @id
    @@api('read')
}

model User {
    id Int @id
    @@api('create,read,update')
}

model AuditLog {
    id Int @id
    @@api('none')
}
```

`npx zen generate -o generated` で、スキーマと同じ出力先に `api-slicing.generated.ts` が作られます。生成に失敗した場合はビルドとデプロイを中止してください。以前の生成物が残る場合があります。

| 指定 | 許可する ORM 操作 |
| --- | --- |
| `read` | findUnique、findUniqueOrThrow、findFirst、findFirstOrThrow、findMany、count、aggregate、groupBy、exists |
| `create` | create、createMany、createManyAndReturn |
| `update` | update、updateMany、updateManyAndReturn |
| `delete` | delete、deleteMany |
| `all` | 上記すべてと upsert |
| `none` または省略 | 非公開 |

CRUD はカンマ区切りで組み合わせられます。`create` と `update` が揃うと upsert も許可します。未知の値、空の要素、属性や操作の重複、all や none と他の値の併記は生成エラーです。実際に使える操作は DB とアダプターにも依存します。

## サーバーでの利用

**外部向け RPC には `publicRpc` を使用してください。** 生成設定だけでは関連フィルターやネストした書き込みを防げません。以下は Hono での組み込み例です。`db` は PolicyPlugin を適用した内部クライアント、`getVerifiedUser` はアプリ側の認証処理です。

```ts
import { RPCApiHandler } from '@zenstackhq/server/api';
import { createHonoHandler } from '@zenstackhq/server/hono';
import { publicRpc } from 'zenstack-api-slicing/rpc';
import { schema } from './generated/schema';
import { apiSlicing } from './generated/api-slicing.generated';

app.all('/api/*', createHonoHandler({
    apiHandler: publicRpc(new RPCApiHandler({ schema }), apiSlicing),
    getClient: async ctx => db.$setAuth(await getVerifiedUser(ctx)),
}));
```

- リクエストごとに認証済みクライアントから公開用クライアントを作ります。内部処理では元のクライアントを使えます。`@@allow` や `@@deny` による認可は別途設定してください。
- 公開ルートは先頭小文字のモデル名と許可操作の組だけです。Raw SQL、Custom Procedure、Sequential Transaction は一律拒否します。
- 安全側に制限し、公開モデル同士でも関連フィールドを含む検索、関連件数の取得、ネストした書き込みを拒否します。JSON 内で関連名と同じキーを使う場合も拒否されます。外部キーの直接変更や DB のカスケード処理は対象外です。必要に応じてポリシーや DB 制約で制御してください。
- この補助処理は ZenStack RPC 用です。別のエンドポイントや内部クライアントを外部に公開しないでください。

## 型とテスト

```ts
const publicDb = db.$setOptions({ ...db.$options, slicing: apiSlicing });
export type PublicDb = typeof publicDb;
// publicDb.order.findMany() は利用可能。publicDb.order.update は型エラー。
```

生成設定は `as const` でモデル名と操作名を保持します。フロントエンド用フックの生成は含みません。

`npm test` でビルド、実際の CLI による [テストスキーマ](tests/schema.zmodel) の生成、型検査、SQLite と Hono を使う HTTP 結合テストを実行します。
