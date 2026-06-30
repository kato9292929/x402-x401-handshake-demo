// x401 + x402 順次ハンドシェイクの最小デモ
// --------------------------------------------------------------------------
// 実装している範囲（実物どおり）:
//   - HTTP の challenge / response 配線
//   - 401 Proof-Required（x401 ペイロードを base64url で搬送）
//   - 検証側の4チェック（challenge一致 / agent一致 / claim充足 / issuer信頼）
//   - 402 Payment-Required（x402 スタイルのペイロード）
//   - prove → pay → 200 の順次フロー
//
// mock している範囲（擬似実装。実プロトコルの中身ではない）:
//   - credential 層: SD-JWT 署名 / wallet / issuer / OpenID4VP の実体
//   - 決済層: オンチェーン決済の実体（tx は固定文字列）
//
// 目的: x401 が x402 の鏡像であること、両者が同一ルートで順次成立することを
//       手元で配線レベルで確認するための検証用スクリプト。設計案・検証用。
// --------------------------------------------------------------------------

const http = require("http");

const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const dec = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

// ---- 検証側（ルート所有者）の設定 ----
const TRUSTED_ISSUERS = ["did:web:issuer.example"];        // x401 trust list（mock）
const REQUIRED_CLAIMS = ["given_name", "family_name", "kyc_status"];
const PRICE = { amount: "0.05", asset: "USDC", network: "base" };
const issuedChallenges = new Map();                          // agentId -> challenge.value

function makeChallenge() {
  return {
    value: "x401:" + Buffer.from(String(Date.now()) + Math.random()).toString("base64url"),
    expires_at: new Date(Date.now() + 120000).toISOString(),
  };
}

const server = http.createServer((req, res) => {
  if (req.url !== "/v1/premium-data") { res.writeHead(404); return res.end("not found"); }

  const proof = req.headers["proof-presentation"];
  const payment = req.headers["payment"];
  const agentId = req.headers["x-agent-id"] || "unknown";

  // ① proof 無し → 401 x401 challenge
  if (!proof) {
    const challenge = makeChallenge();
    issuedChallenges.set(agentId, challenge.value);
    const payload = {
      scheme: "x401",
      version: "0.1.0",
      proof: {
        presentation_protocol: "openid4vp",
        dcql_query: {
          credentials: [{
            id: "identity",
            format: "dc+sd-jwt",
            meta: { vct_values: ["https://credentials.example.com/identity"] },
            claims: [
              { path: ["given_name"] },
              { path: ["family_name"] },
              { path: ["kyc_status"], values: ["verified"] },
            ],
          }],
        },
        challenge,
        issuers: { trust_establishment_url: "https://verifier.example/.well-known/x401/trust/identity" },
      },
    };
    res.writeHead(401, { "Proof-Required": enc(payload), "Cache-Control": "no-store" });
    return res.end("identity required");
  }

  // proof の4チェック
  let vp;
  try { vp = dec(proof); } catch { res.writeHead(400); return res.end("bad presentation"); }
  const checks = {
    challenge_match: vp.challenge === issuedChallenges.get(agentId),
    agent_match: vp.agent_id === agentId,
    credential_satisfied: REQUIRED_CLAIMS.every((c) => vp.claims && c in vp.claims) && vp.claims.kyc_status === "verified",
    issuer_trusted: TRUSTED_ISSUERS.includes(vp.issuer),
  };
  if (!Object.values(checks).every(Boolean)) {
    res.writeHead(401, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ error: "proof_invalid", checks }));
  }

  // ② proof OK / payment 無し → 402 x402 challenge
  if (!payment) {
    const payPayload = {
      scheme: "x402",
      version: "1",
      accepts: [{ ...PRICE, pay_to: "0xVerifierWallet", resource: "/v1/premium-data" }],
    };
    res.writeHead(402, { "Payment-Required": enc(payPayload), "Cache-Control": "no-store" });
    return res.end("payment required");
  }

  // 決済検証（mock）
  let pay;
  try { pay = dec(payment); } catch { res.writeHead(400); return res.end("bad payment"); }
  if (!(pay.asset === PRICE.asset && pay.amount === PRICE.amount && pay.tx)) {
    res.writeHead(402, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: "payment_invalid" }));
  }

  // ③ 両方成立 → 200
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    resource: "/v1/premium-data",
    granted_to: {
      agent: agentId,
      principal: `${vp.claims.given_name} ${vp.claims.family_name}`,
      kyc: vp.claims.kyc_status,
    },
    data: { jin_index: 102.4, as_of: "2026-06-27" },
  }));
});

async function run() {
  await new Promise((r) => server.listen(8401, r));
  const url = "http://127.0.0.1:8401/v1/premium-data";
  const agentId = "did:web:agent.x402jp";
  const L = (...a) => console.log(...a);

  L("── x401 + x402 順次ハンドシェイク（ローカル検証）──\n");

  // 1回目: 認証情報なし
  L("① POST /v1/premium-data （credential なし）");
  let res = await fetch(url, { method: "POST", headers: { "x-agent-id": agentId } });
  L("   ←", res.status, res.statusText);
  const x401 = dec(res.headers.get("proof-required"));
  L("   Proof-Required:", x401.scheme, x401.version, "/ protocol:", x401.proof.presentation_protocol);
  L("   要求 claim:", x401.proof.dcql_query.credentials[0].claims.map((c) => c.path[0]).join(", "));

  // wallet の VP を生成（mock）
  const vp = {
    agent_id: agentId,
    issuer: "did:web:issuer.example",
    challenge: x401.proof.challenge.value,
    claims: { given_name: "Masato", family_name: "Kato", kyc_status: "verified" },
  };

  // 2回目: proof を付けて再送
  L("\n② POST + Proof-Presentation （wallet VP / mock）");
  res = await fetch(url, { method: "POST", headers: { "x-agent-id": agentId, "proof-presentation": enc(vp) } });
  L("   ←", res.status, res.statusText);
  const x402 = dec(res.headers.get("payment-required"));
  L("   Payment-Required:", x402.accepts[0].amount, x402.accepts[0].asset, "on", x402.accepts[0].network);

  // 決済 artifact を生成（mock）
  const payment = { asset: "USDC", amount: "0.05", tx: "0xmocktxhash", network: "base" };

  // 3回目: proof + payment を付けて再送
  L("\n③ POST + Proof-Presentation + Payment");
  res = await fetch(url, {
    method: "POST",
    headers: { "x-agent-id": agentId, "proof-presentation": enc(vp), payment: enc(payment) },
  });
  L("   ←", res.status, res.statusText);
  L("   body:", JSON.stringify(await res.json()));

  // 失敗系の確認: issuer が trust list 外
  L("\n④ 失敗系: 信頼されていない issuer の VP");
  const badVp = { ...vp, issuer: "did:web:untrusted.example" };
  res = await fetch(url, { method: "POST", headers: { "x-agent-id": agentId, "proof-presentation": enc(badVp) } });
  L("   ←", res.status, res.statusText, "/", JSON.stringify(await res.json()));

  server.close();
}

run();
