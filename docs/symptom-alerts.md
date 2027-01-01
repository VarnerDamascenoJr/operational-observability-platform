# Alertas e incidentes

Comece por [alertas ativos](http://localhost:3103/alerts?status=firing).
Anote serviço, ambiente, rota e horário. Confirme o impacto no Grafana e
[correlacione traces e logs](correlation.md). Se vários alertas descreverem
o mesmo impacto, abra um incidente e anexe os demais como evidências.

## Erro HTTP alto

**`OOPHighHttpErrorRate` · warning** — mais de 20% das requisições de uma
rota retornaram 5xx desde o início do processo. A regra exclui `/metrics`.

No [painel técnico](http://localhost:3001/d/oop-service-technical), localize
a rota e abra um trace com erro. Compare o início das falhas com implantações
recentes e confira a dependência. Após a correção, confirme a queda de novos
5xx e a retomada dos sucessos. O contador acumulado pode manter o alerta ativo.

<a name="latencia-http-alta"></a>

## Latência HTTP alta

**`OOPHighHttpLatency` · warning** — p95 da rota acima de 100 ms nos últimos
cinco minutos, excluindo `/metrics`. Compare a média e o p95 em
[`/metrics/latency-distribution`](http://localhost:3103/metrics/latency-distribution).
Essa consulta resume o processo. Confira a janela de cinco minutos na
[regra do Prometheus](http://localhost:9090/alerts).

Se predominam respostas 2xx, procure o span mais lento e confira a fila,
o banco e a dependência. Na demo, verifique `dependency=slow`.
Se as transações falham, priorize os erros.

## Consumo acelerado de error budget

**`OOPSloErrorBudgetBurn` · page** — para o mesmo SLI, o ritmo de consumo
atingiu pelo menos 4 na janela curta e 2 na longa.

Confira sucessos e degradação no [painel de transações](http://localhost:3001/d/oop-demo-business).
Compare [ritmo, estado e controle de processo](slo-error-budget.md#consultar-o-histórico).
Verifique a meta e a data das avaliações antes de atribuir o consumo ao tráfego atual.
Priorize esse impacto e use os alertas técnicos para localizar a causa.

<a name="queda-de-transacoes-bem-sucedidas"></a>

## Queda de transações bem-sucedidas

**`OOPSuccessfulTransactionsDrop` · warning** — a taxa de sucessos dos últimos
cinco minutos ficou abaixo de metade da taxa da hora anterior por cinco
minutos consecutivos. A referência exige pelo menos dez sucessos e exclui
os cinco minutos atuais.

Compare demanda, falhas e disponibilidade das métricas. Uma queda de volume
pode refletir menor demanda. Verifique o alvo no Prometheus antes de concluir
que o serviço caiu.

## Dependência indisponível

1. No Tempo, identifique o span com erro ou timeout. Confirme a falha no Loki
   pelo mesmo `trace_id` e verifique a configuração da aplicação.
2. Acione o responsável pela dependência. Use o procedimento autorizado de
   mitigação ou rollback do serviço. Avalie o impacto antes de aumentar
   tentativas ou tempos de espera.
3. Com tráfego representativo, confirme a recuperação dos sucessos, erros e p95.
   Ausência de telemetria não comprova recuperação. Se o impacto persistir, escale.

## Roteamento local

As [regras](../observability/prometheus/rules/operational-alerts.yml) usam
limiares de demonstração. Calibre-os com o histórico de cada serviço.
O [Alertmanager](../observability/alertmanager/alertmanager.yml) agrupa por nome,
serviço e ambiente e envia disparos e resoluções a
`POST http://host.docker.internal:3103/alerts/webhook`. O destino local não
notifica pessoas. O webhook não exige autenticação. Se a entrega falhar,
confira se a API está acessível na porta 3103 e verifique a saúde do banco.

O PostgreSQL mantém o último estado por `fingerprint`. Reenvios da mesma
ocorrência não reabrem alertas resolvidos. Uma ocorrência mais recente pode
reabri-los. `GET /alerts` lista até 1.000 registros por atualização mais recente.
Filtre por `status=firing` ou `status=resolved`.

## Registrar um incidente

Com a [API local](../README.md#executar-localmente) e `jq`, abra um caso de
demonstração. Para associar um SLO, inclua um `sloId` do mesmo serviço.
`sourceAlert` registra uma cópia do alerta como evidência. A API não valida
o fingerprint nem sincroniza mudanças posteriores.

```bash
api=http://localhost:3103
incident=$(curl -fsS "$api/incidents" -H 'Content-Type: application/json' -d '{
  "project":{"slug":"portfolio-observability","name":"Portfolio Observability"},
  "service":{"slug":"operational-observability-platform","name":"Operational Observability Platform","environment":"development"},
  "title":"Falhas na transação de demonstração","severity":"warning",
  "sourceAlert":{"name":"OOPHighHttpErrorRate","severity":"warning","fingerprint":"demo-local"},
  "hypotheses":[{"statement":"A dependência simulada está indisponível.","confidence":"medium"}]
}' | jq -er '.id')
curl -fsS "$api/incidents/$incident/suggestions"
```

As sugestões fornecem consultas para executar no Tempo e no Loki, de 15 minutos
antes da detecção até agora ou até o encerramento. Confirme o ambiente.
A busca usa o slug do serviço e prioriza erros ou spans acima de 100 ms
conforme o alerta. Nos demais casos, a busca é ampla.

`GET /incidents` lista os mais recentes primeiro. `limit` aceita 1 a 100 e
vale 50 por padrão. Envie `nextCursor` como `cursor` para avançar.

| Rota                                                        | Uso                                                                    |
| ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /incidents/{id}`                                       | Consultar detalhes, evidências e linha do tempo                        |
| `PATCH /incidents/{id}`                                     | Atualizar o caso de `open` para `investigating` ou `mitigated`         |
| `POST /incidents/{id}/evidence`                             | Anexar alerta, painel, trace, log, roteiro ou nota sem dados sensíveis |
| `POST /incidents/{id}/timeline`                             | Registrar observações e decisões com `type` e `title`                  |
| `POST /incidents/{id}/hypotheses`                           | Enviar `statement` e `confidence`                                      |
| `POST /incidents/{id}/hypotheses/{hypothesisId}/confidence` | Enviar `scoreDelta`, `reason` e, opcionalmente, `evidenceId`           |

A confiança inicial é 0,25 (`low`), 0,50 (`medium`) ou 0,75 (`high`).
O ajuste aceita valores de −1 a 1, exceto zero. O resultado fica entre 0 e 1.
`confidenceHistory` preserva os ajustes. `hypothesisSummary` exclui hipóteses
rejeitadas e mostra a mais provável e a incerteza restante.

### Encerrar

Confirme a recuperação. O encerramento exige `rootCause` e `preventiveActions`, grava
`resolvedAt` e um evento na linha do tempo. Um caso resolvido não pode ser reaberto.

```bash
curl -fsS -X PATCH "$api/incidents/$incident" -H 'Content-Type: application/json' \
  -d '{"status":"resolved","rootCause":"Falha simulada na demo.","preventiveActions":"Separar o tráfego de teste nas próximas medições."}'
```
