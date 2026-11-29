# Dependency pins by path, from `git log -1 --format=%H -- <path>`

**Status:** generated 30 November 2026 for action X-20 (`CROSS_PHASE_DECISIONS.md` §12.3, read at `0d0341f`). **Supersedes the
short-SHA table in `DEPENDENCY_PINS.md`** for the paths it lists; that file keeps the reasoning and the ancestry facts. Each cell is
the **full SHA of the last commit that changed that path on that branch**, or **absent** where the branch has no such file. A cell
equal across branches means the same version; a different SHA means a different version. **A pin records a version relied on; it does
not put that code in P14's tree** (P14 is cut from `main`). A pin is invalidated by any later commit to its path on its branch.

Branch heads at generation (read with `git rev-parse`):

| Branch | Head |
|---|---|
| main | `031e4db138c6955d16a17b27998c5dc54a26eb10` |
| P9 | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` |
| P10 | `4ba39e9909abe50f6f4472fc037f7b722b5d41bc` |
| P11 | `4652c7450b5963a895d34a1bfb833ac0c5039659` |
| P12 | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` |
| P13 | `4c7dcede588ef31fd1161454a614e23d211d3456` |
| P15 | `82024afa83507a90f94cfd8c532cb8f268fbf334` |

(P10 and P15 are based on `feat/p9-paystack`; P11, P12, P13 and P14 on `main`. P10 and P15 had merge-base `7a80448` with P9 at the previous refresh; this table does not recompute ancestry.)

| Path | main | P9 | P10 | P11 | P12 | P13 | P15 |
|---|---|---|---|---|---|---|---|
| `apps/api/src/integrations/payments/paystack-provider.ts` | absent | `3a162bb75459df9bf68c46b61b0a6500baeacee7` | `3a162bb75459df9bf68c46b61b0a6500baeacee7` | absent | absent | absent | `3a162bb75459df9bf68c46b61b0a6500baeacee7` |
| `apps/api/src/platform/money.ts` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` | `3106e1ffb850fd66584251c03ca6bb615126b6f7` |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | absent | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` | absent | absent | absent | absent | absent |
| `docs/architecture/CROSS_PHASE_HEAD_UPDATE.md` | absent | `c94848fa185936d2d5d78cab744e5ce57a851a1b` | absent | absent | absent | absent | absent |
| `docs/architecture/CROSS_PHASE_HEAD_UPDATE_2.md` | absent | `70e0cd134b08a5635230fc9da46804737df5bf44` | absent | absent | absent | absent | absent |
| `docs/architecture/CROSS_PHASE_REVIEW_PACKAGE.md` | absent | `7511faa100ae2111bc4afe32da42e2859120b568` | absent | absent | absent | absent | absent |
| `docs/architecture/P10_IMPLEMENTATION_PLAN.md` | absent | absent | `d147dbc62fde624ae574902e575279e4b98b0903` | absent | absent | absent | absent |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | absent | absent | `4ba39e9909abe50f6f4472fc037f7b722b5d41bc` | absent | absent | absent | absent |
| `docs/architecture/P10_P6_CHART_SUBMISSION.md` | absent | absent | `ed20d29c648b045c2dd1988379fa1fcbb22cd603` | absent | absent | absent | absent |
| `docs/architecture/P10_P9_CONTRACT_REQUESTS.md` | absent | absent | `96ff04cdf2127bf59a8097b8a7e21bd432cd1b1d` | absent | absent | absent | absent |
| `docs/architecture/P10_RECOVERY_REVIEW.md` | absent | absent | `0c40e753fcb199cb5c811a39c79352353866b3ef` | absent | absent | absent | absent |
| `docs/architecture/P10_RESTRICTION_COMPATIBILITY.md` | absent | absent | `eea71b6072f9e6e59c88679ee681eb983e6247aa` | absent | absent | absent | absent |
| `docs/architecture/P11_IMPLEMENTATION_PLAN.md` | absent | absent | absent | `4652c7450b5963a895d34a1bfb833ac0c5039659` | absent | absent | absent |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | absent | absent | absent | absent | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` | absent | absent |
| `docs/architecture/P13_IMPLEMENTATION_PLAN.md` | absent | absent | absent | absent | absent | `4c7dcede588ef31fd1161454a614e23d211d3456` | absent |
| `docs/architecture/P15_IMPLEMENTATION_PLAN.md` | absent | absent | absent | absent | absent | absent | `82024afa83507a90f94cfd8c532cb8f268fbf334` |
| `docs/architecture/P15_ROLE_RUNTIME_MATRIX.md` | absent | absent | absent | absent | absent | absent | `87f3c33bc664eb2a119ca25963b0214eae3f4e41` |
| `docs/architecture/P9_CROSS_PHASE_CONTRACT.md` | absent | `13f551a5cd8b161d795ed75d708a86cca9d183b8` | absent | absent | absent | absent | absent |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | absent | `540532b343d8c76f59776f62cc5295fffa9ace40` | absent | absent | absent | absent | absent |
| `docs/architecture/P9_HOSTILE_VALIDATION.md` | absent | `379830ee34b9ca83a367d0a27b434cccc4f7ca24` | absent | absent | absent | absent | absent |
| `docs/architecture/P9_IMPLEMENTATION_PLAN.md` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `0225ce97d6df4d61ff5cc2eb1ece1f0cfc702726` | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` |
| `docs/architecture/P9_LOCAL_READINESS_REPORT.md` | absent | `0dbcea56d143685b756a7c8524d8eb8730a22d40` | `0dbcea56d143685b756a7c8524d8eb8730a22d40` | absent | absent | absent | `0dbcea56d143685b756a7c8524d8eb8730a22d40` |
| `docs/architecture/P9_MONEY_FLOW_MATRIX.md` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `9acfbe07e68772c70ffe504c68c7c70d92f2d3b9` | `0e97374afd19ff0747daed9e804ef43336667d47` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `10d724303bca71ec053f197ce1c9e89bb9153b6c` | `0e97374afd19ff0747daed9e804ef43336667d47` |
| `docs/architecture/P9_PAYOUT_DEPENDENCY_RECORD.md` | absent | `3433929f0b7c6df729466fc9af9f6569bacd458b` | `3433929f0b7c6df729466fc9af9f6569bacd458b` | absent | absent | absent | `3433929f0b7c6df729466fc9af9f6569bacd458b` |
| `docs/architecture/P9_PAYSTACK_DVA_RESEARCH.md` | absent | `a87c47f275ce7e9f2d21f4a149683f7b8e95a0a6` | `a87c47f275ce7e9f2d21f4a149683f7b8e95a0a6` | absent | absent | absent | `a87c47f275ce7e9f2d21f4a149683f7b8e95a0a6` |
| `docs/architecture/P9_SANDBOX_IN_CI.md` | absent | `ea0402a9c68d06681161c60f7a51596b49fd0e4f` | `ea0402a9c68d06681161c60f7a51596b49fd0e4f` | absent | absent | absent | `ea0402a9c68d06681161c60f7a51596b49fd0e4f` |
| `docs/architecture/P9_STATUS_AND_CLOSING_PLAN.md` | absent | `47a05321d1acf6b756a503aed6fe1eb6010ac70e` | absent | absent | absent | absent | absent |
| `docs/architecture/RESTRUCTURING_MAP.md` | `e9c6882be417d6cb6b7c50a6d0982abb106fb939` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `e9c6882be417d6cb6b7c50a6d0982abb106fb939` | `e9c6882be417d6cb6b7c50a6d0982abb106fb939` | `e9c6882be417d6cb6b7c50a6d0982abb106fb939` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` |
| `docs/architecture/lanes/P11_LANE.md` | absent | absent | absent | `7a785327c72407ff4ed9436e883950d3cce248b8` | absent | absent | absent |
| `docs/architecture/lanes/P12_LANE.md` | absent | absent | absent | absent | `40350f270ff8a67d0e5cd49f951b4c2ed174e743` | absent | absent |
| `docs/architecture/lanes/P13_LANE.md` | absent | absent | absent | absent | absent | `eb7df90af4cd1935ccd56e67c618676ffa2ff467` | absent |
| `docs/architecture/lanes/P15_LANE.md` | absent | absent | absent | absent | absent | absent | `3957d989919ba0dba7c95faf2d38d00f519f1b7c` |
| `docs/business/BUSINESS_RULES.md` | `a3e801ae7e384daac932bc235bcdc0d2a288f6fd` | `5e7cc9ec1d29e3ba677b973f21870c19eea44552` | `d4e5c012d80ede1d7925d4b684af4c3c7b8ac816` | `a3e801ae7e384daac932bc235bcdc0d2a288f6fd` | `a3e801ae7e384daac932bc235bcdc0d2a288f6fd` | `a3e801ae7e384daac932bc235bcdc0d2a288f6fd` | `5e7cc9ec1d29e3ba677b973f21870c19eea44552` |
| `docs/business/P10_OWNER_BILLING.md` | absent | absent | `23c1ecbc0f2881cfef83c73af1d1590238370b6b` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_BILLING_CONFIRMATION.md` | absent | absent | `3869154b6875800420e94afb8a282045fec7d936` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_BILLING_FOLLOWUP.md` | absent | absent | `5a8ca3b9cf73980be389ad3bc3c5ed32c4cfcab3` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_BILLING_PAYSTACK.md` | absent | absent | `894a0910e4b22983a777f0c9e3c5ec66cf110533` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_BILLING_SECOND_FOLLOWUP.md` | absent | absent | `588f7ad57300fdb5913e196445bab4db939ef073` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_RULE_NOTES.md` | absent | absent | `2b6059def0cb1fb64ece467b722f865ba5cfdd9d` | absent | absent | absent | absent |
| `docs/business/P10_OWNER_SUSPENSION_ACCESS.md` | absent | absent | `0834133d7fc6f5d4d4cf73991a6aa5209fe258d4` | absent | absent | absent | absent |
| `docs/business/P10_TRANSACTPAY_QUESTIONS.md` | absent | absent | `f91cc930beafa425fd450d4c46794ac2d3794127` | absent | absent | absent | absent |
| `docs/business/P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md` | absent | absent | absent | `883a8e3dc867712e717dcc9dd4d4a7075e2f7df0` | absent | absent | absent |
| `docs/business/P11_OWNER_LOANS_INVESTMENTS.md` | absent | absent | absent | `202a34f3076858f012f62326ecc4dde004b7ce38` | absent | absent | absent |
| `docs/business/P11_OWNER_Q4_CLARIFICATION.md` | absent | absent | absent | `8c8fde0e97188ba225d5199a79f12220f0fcc00a` | absent | absent | absent |
| `docs/business/P12_OWNER_PLATFORM_SERVICES.md` | absent | absent | absent | absent | `6e7362374ee34cd50650118df85628ee81f10c62` | absent | absent |
| `docs/business/P13_OWNER_FRONTEND.md` | absent | absent | absent | absent | absent | `109e1b79855aa0a259cf9663d762a6387ccd2682` | absent |
| `docs/business/P15_OWNER_INFRASTRUCTURE.md` | absent | absent | absent | absent | absent | absent | `b6cc1060fc4022a90a08ba96b565c1b83f920e35` |
| `docs/business/P9_CUSTODY_CONFIRMATION_REQUEST.md` | absent | `b22abf0fd9653cdce06f708709a28fca0ea85678` | `b22abf0fd9653cdce06f708709a28fca0ea85678` | absent | absent | absent | `b22abf0fd9653cdce06f708709a28fca0ea85678` |
| `docs/business/P9_OWNER_PAYMENTS.md` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` | `b9dc4d58014f6bf3db6e361b047d0d07fbea6355` |
| `docs/business/P9_OWNER_PAYSTACK.md` | absent | `1081e2cdc4dd42b108f401e3d4e4ed685294ac36` | `1081e2cdc4dd42b108f401e3d4e4ed685294ac36` | absent | absent | absent | `1081e2cdc4dd42b108f401e3d4e4ed685294ac36` |
| `docs/business/P9_OWNER_PLATFORM_WALLET_PERMISSION.md` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` | `e4501b7e00a9ab47bea10e15827cd6870e80f3ac` |
| `docs/business/P9_OWNER_WALLET_FLOW_CONFIRMATION.md` | absent | `2db82309ad1d61d1ae139cf334f0972897af9e49` | absent | absent | absent | absent | absent |
| `docs/business/P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md` | absent | `3b0dec7832fb1fbb6aaef6d1bcc949b9a386c85c` | absent | absent | absent | absent | absent |
| `docs/business/P9_PAYSTACK_REQUIREMENTS_REQUEST.md` | absent | `9e0a936806d0f50b5d09554faad64a2b94bbcee4` | `9e0a936806d0f50b5d09554faad64a2b94bbcee4` | absent | absent | absent | `9e0a936806d0f50b5d09554faad64a2b94bbcee4` |
| `docs/business/P9_PAYSTACK_REQUIREMENTS_SENT.md` | absent | `1ab10a84954f9bfcd5f898b9f02275a28b38c4cc` | `1ab10a84954f9bfcd5f898b9f02275a28b38c4cc` | absent | absent | absent | `1ab10a84954f9bfcd5f898b9f02275a28b38c4cc` |
| `docs/business/P9_TRANSACTPAY_CLOSURE_CHECKLIST.md` | absent | `c26b61d074e5f47cb564f1e96286bd8910c69188` | `c26b61d074e5f47cb564f1e96286bd8910c69188` | absent | absent | absent | `c26b61d074e5f47cb564f1e96286bd8910c69188` |
| `docs/business/P9_TRANSACTPAY_FOLLOWUP.md` | `6682808c5604c685166c5a170f0a5463149f8f5f` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `6682808c5604c685166c5a170f0a5463149f8f5f` | `6682808c5604c685166c5a170f0a5463149f8f5f` | `6682808c5604c685166c5a170f0a5463149f8f5f` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` |
| `docs/business/P9_TRANSACTPAY_QUESTIONS.md` | `34f73aebb21b7b402b129bf4a17c1b46f3c890e1` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` | `34f73aebb21b7b402b129bf4a17c1b46f3c890e1` | `34f73aebb21b7b402b129bf4a17c1b46f3c890e1` | `34f73aebb21b7b402b129bf4a17c1b46f3c890e1` | `e60d1c9e3fc4a91c864869d96aade5256796f65b` |
| `packages/contracts/openapi/v1.json` | `d9a4ba52f6728319adb6573314de1b3e277eacd8` | `5c53edb6b3216621b601ec08d09fd71c74f5c55e` | `5c53edb6b3216621b601ec08d09fd71c74f5c55e` | `d9a4ba52f6728319adb6573314de1b3e277eacd8` | `d9a4ba52f6728319adb6573314de1b3e277eacd8` | `d9a4ba52f6728319adb6573314de1b3e277eacd8` | `5c53edb6b3216621b601ec08d09fd71c74f5c55e` |
| `packages/contracts/src/primitives.ts` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` | `b7727a642b37968976db2ea804ac96faaac72200` |
| `packages/db/sql/bootstrap/roles.sql` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `dc3934eae817342c1a46b9a3cadebd9a671d1ea1` | `dc3934eae817342c1a46b9a3cadebd9a671d1ea1` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `dc3934eae817342c1a46b9a3cadebd9a671d1ea1` |
| `packages/db/sql/checks/worker-role.sql` | absent | `d3391ff01e30b240ab4483cc640b6caba5cf687a` | `d3391ff01e30b240ab4483cc640b6caba5cf687a` | absent | absent | absent | `d3391ff01e30b240ab4483cc640b6caba5cf687a` |
| `packages/db/test/support/lock-analysis.ts` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` |
| `packages/db/test/support/lock-plan.ts` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | `426fc437e9257c3b1ed528c06aab9e498016e5e9` |

**How to read a row.** Take a document P14 relies on, for example `docs/architecture/P9_IMPLEMENTATION_PLAN.md`. If the P9 column
and the P10 column differ, P10's tree holds an older copy than P9's current one. If a cell says **absent**, the branch does not
contain the file and anything it says about it is by reference only.
