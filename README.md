# zenstack-api-slicing

[Qiita の設計記事](https://qiita.com/kitahide12123/items/ab237c015d3aa36d312b) に基づく ZenStack v3 CLI プラグインです。ZModel の `@@api` から [API Slicing](https://zenstack.dev/docs/orm/advanced/slicing) の許可リストを生成します。Node.js 24、ZenStack 3.10.5 で検証しています。

**0.2.0 の破壊的変更** この版では、属性を省略するとモデルの全 CRUD とカスタムプロシージャが公開されます。npm 版 0.1.0 から更新する前に、内部専用モデルに `@@api('none')`、内部専用プロシージャに `@@@api('none')` を追加してください。再生成後に `includedModels` と `includedProcedures` を確認してください。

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

ビルド済みファイルを配布する場合は、このリポジトリで `npm ci && npm pack` を実行し、利用先で `npm install /path/to/zenstack-api-slicing-0.2.0.tgz` を実行します。

</details>

インストール後、次のように ZModel に登録します。

```zmodel
plugin apiSlicing {
    provider = "zenstack-api-slicing"
}

model Product {
    id Int @id
    // 属性を省略すると全 CRUD を公開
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
| `all` または省略 | 上記すべてと upsert |
| `none` | 非公開 |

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
- 公開ルートは、先頭小文字のモデル名と許可操作の組、および非公開指定のないカスタムプロシージャです。Raw SQL と Sequential Transaction の直接呼び出しは拒否します。
- 標準 CRUD では、公開モデル同士でも関連フィールドを含む検索、関連件数の取得、ネストした書き込みを拒否します。JSON 内で関連名と同じキーを使う場合も拒否されます。外部キーの直接変更や DB のカスケード処理は対象外です。必要に応じてポリシーや DB 制約で制御してください。
- この補助処理は ZenStack RPC 用です。別のエンドポイントや内部クライアントを外部に公開しないでください。

## カスタムプロシージャ

参照・更新ともに既定で公開されます。内部専用にする場合は末尾に `@@@api('none')`（@ は3つ）を付けます。`@@@api` と `@@@api('all')` は明示的な公開指定です。モデルの `@@api('all')` はプロシージャに影響しません。次の例では注文の標準 CRUD を参照専用にし、更新は注文確定処理に限定します。

```zmodel
model Order {
    id Int @id
    confirmed Boolean @default(false)
    @@api('read')
}

procedure orderCount(): Int
mutation procedure confirmOrder(id: Int): Int
procedure secret(): String @@@api('none')
```

`npx zen generate -o generated` を再実行すると、`apiSlicing.includedProcedures` に `orderCount` と `confirmOrder` が入ります。`secret` は内部専用です。処理本体は ZenStack の `procedures` に実装します。

```ts
const db = new ZenStackClient(schema, {
    dialect,
    procedures: {
        orderCount: ({ client }) => client.order.count(),
        confirmOrder: async ({ client, args }) => {
            const result = await client.order.updateMany({
                where: { id: args.id, confirmed: false },
                data: { confirmed: true },
            });
            return result.count;
        },
        secret: () => 'internal',
    },
}).$use(new PolicyPlugin());
```

上記の Hono 設定で使えるルートは次のとおりです。

| リクエスト | 動作 |
| --- | --- |
| `GET /api/$procs/orderCount` | 認可された注文数を返す |
| `POST /api/$procs/confirmOrder` | JSON 本文 `{"args":{"id":1}}` で注文を確定し、更新件数を返す |
| `GET /api/$procs/secret` | 403 |

**プロシージャ内の権限に注意してください。** `publicRpc` は公開名を確認してから、リクエストの認証情報とポリシーを引き継いだ内部クライアントで処理を実行します。標準 CRUD 用の操作制限と関連フィールド制限は、処理本体には適用しません。上のモデル例では認可ルールを省略しています。実際には `@@allow` 等で対象の注文への参照・更新を認可し、業務上の実行権限も確認してください。[テストスキーマ](tests/schema.zmodel) にテナント別の例があります。

## 型とテスト

```ts
const publicDb = db.$setOptions({ ...db.$options, slicing: apiSlicing });
export type PublicDb = typeof publicDb;
// publicDb.order.findMany() は利用可能。publicDb.order.update は型エラー。
```

生成設定は `as const` でモデル名と操作名を保持します。フロントエンド用フックの生成は含みません。

`npm test` でビルド、実際の CLI による [テストスキーマ](tests/schema.zmodel) の生成、型検査、SQLite と Hono を使う HTTP 結合テストを実行します。
