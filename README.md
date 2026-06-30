# x402-x401-handshake-demo

x401とx402を同一のHTTPルート上で順次成立させる最小デモ。x402 Inc.による独立した検証用の実装です。

## スコープ（先に読んでください）

このリポジトリが実装しているのはHTTPのchallenge/response配線だけです。

- 実物どおり: 401 Proof-Requiredの発行、検証側の4チェック(challenge一致 / agent一致 / claim充足 / issuer信頼)、402 Payment-Required、prove→pay→200の順次フロー
- mock: credential層(SD-JWT署名 / wallet / issuer / OpenID4VP の実体)と決済層(オンチェーン決済)。txは固定の擬似値です。

実プロトコルのクレデンシャル本体や実決済は含みません。x401とx402が同型の往復で、同一の境界に同居できることを手元で確認するための検証用です。

## 確認できること

401で身元を要求され、提示を載せると402で支払いを要求され、両方を満たすと200が返る。trust list外のissuerは弾かれる。

## 実行

Node 18以上。

```
npm start
```

## 実行結果

```
① POST /v1/premium-data （credential なし）
   ← 401 Unauthorized
   Proof-Required: x401 0.1.0 / protocol: openid4vp
   要求 claim: given_name, family_name, kyc_status

② POST + Proof-Presentation （wallet VP / mock）
   ← 402 Payment Required
   Payment-Required: 0.05 USDC on base

③ POST + Proof-Presentation + Payment
   ← 200 OK
   body: { granted_to: { principal: "Masato Kato", kyc: "verified" }, data: {...} }

④ 失敗系: 信頼されていない issuer の VP
   ← 401 Unauthorized
   checks: { challenge_match:true, agent_match:true, credential_satisfied:true, issuer_trusted:false }
```

## 仕組み

x401は`Proof-Required`ヘッダにbase64urlでチャレンジを載せ、エージェントがwalletの提示を組み立てて再送する。x402は`Payment-Required`で同じ往復を支払いについて行う。402が「払えるか」を、401が「誰か」を聞く、という違いだけで配線は同型になっている。

## 参照

- x401 仕様サイト: https://x401.id
- x401 公式リポジトリ: https://github.com/proof/x401
- x402: https://x402.org

## ライセンス

MIT
