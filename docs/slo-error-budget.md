# SLOs e orçamento de erro

Um SLO define metas por serviço e horizonte de 1 a 90 dias. Cada indicador
(SLI) mede a fração de eventos bem-sucedidos (`availability`) ou dentro
do limite de duração (`latency`). A API calcula os resultados com as
contagens enviadas pelo cliente.

## Criar ou atualizar

Use a [API local](../README.md#executar-localmente) e `jq`. Liste as definições
com `GET /slos`. O exemplo salva o ID para os comandos seguintes.

> Repetir `POST /slos` com o mesmo serviço e `slug` atualiza a definição.
> Envie todos os objetivos que deseja manter. A remoção de um indicador
> [apaga também suas janelas](../migrations/0003_create_slo_tables.sql).

```bash
api=http://localhost:3103
slo=$(curl -fsS "$api/slos" -H 'Content-Type: application/json' -d '{
  "project":{"slug":"portfolio-observability","name":"Portfolio Observability"},
  "service":{"slug":"operational-observability-platform","name":"Operational Observability Platform","environment":"development"},
  "slug":"demo-transaction-slo","name":"Transações da demo","windowDays":7,
  "objectives":[
    {"type":"availability","targetPercentage":99},
    {"type":"latency","targetPercentage":95,"latencyThresholdMilliseconds":500}
  ]
}' | jq -er '.id')
```

Inclua ao menos um indicador, sem repetir tipos. As metas devem ser maiores
que 0% e menores que 100%. O limite de latência aceita de 1 a 60.000 ms.

## Avaliar uma janela

Informe todos os indicadores cadastrados. Uma nova avaliação do mesmo
intervalo atualiza as contagens. `source.kind` aceita `manual` (padrão),
`fixture` ou `prometheus`. Os campos `query` e `period` registram a origem.
A API não executa PromQL.

```bash
curl -fsS "$api/slos/$slo/evaluations" -H 'Content-Type: application/json' -d '{
  "windowStartedAt":"2026-09-13T00:00:00.000Z",
  "windowEndedAt":"2026-09-14T00:00:00.000Z",
  "indicators":{
    "availability":{"totalEvents":1000,"goodEvents":995},
    "latency":{"totalEvents":1000,"goodEvents":940}
  },
  "source":{"kind":"manual","period":"1d"}
}'
```

| Indicador       | Meta | Observado | Eventos ruins / permitidos | Consumo | Saldo |
| --------------- | ---- | --------- | -------------------------- | ------- | ----- |
| Disponibilidade | 99%  | 99,5%     | 5 / 10                     | 50%     | 50%   |
| Latência        | 95%  | 94%       | 60 / 50                    | 120%    | −20%  |

O orçamento permite `total × (1 − meta / 100)` eventos ruins. O consumo é
`100 × ruins / permitidos`. O saldo é `100 − consumo`.

Aqui, `overallStatus` é `breached` porque a latência ficou abaixo da meta.
Sem eventos, o indicador retorna `no_data` e percentuais nulos. O estado geral
prioriza `breached`, depois `no_data` e, por último, `ok`.

## Consultar o histórico

Use `GET /slos/{id}` com os sufixos abaixo. Os exemplos mostram os valores padrão.

| Sufixo                                        | O que consultar                                                                                       |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `/status`                                     | Última avaliação de cada indicador                                                                    |
| `/rolling-windows?limit=14`                   | Série cronológica, volumes, média e mínimo observados, consumo máximo e janelas violadas ou sem dados |
| `/burn-rate?shortWindows=1&longWindows=6`     | Ritmo de consumo recente e sustentado                                                                 |
| `/process-control?limit=14&baselineWindows=5` | Mudanças na taxa de eventos ruins                                                                     |
| `/risk-forecast?limit=30&baselineWindows=6`   | Risco de violação na próxima janela e desempenho das previsões anteriores                             |

### Ritmo de consumo

O `burnRate` divide o percentual consumido pelo esperado para o tempo coberto
em relação ao horizonte do SLO. Em um dia de um SLO de sete dias, o esperado
é cerca de 14,29%. Consumir 50% representa um ritmo de aproximadamente 3,5.

| Severidade | Condição                                                |
| ---------- | ------------------------------------------------------- |
| `page`     | Curta ≥ 4 e longa ≥ 2                                   |
| `warning`  | Apenas uma atinge seu limiar                            |
| `watch`    | Nenhuma atinge seu limiar, mas alguma chega a 1 ou mais |
| `ok`       | Ritmos disponíveis abaixo de 1                          |
| `no_data`  | Ambos indisponíveis                                     |

O [alerta do Prometheus](symptom-alerts.md#consumo-acelerado-de-error-budget)
usa a última avaliação e até seis avaliações recentes, mesmo que a consulta
à API use outros parâmetros.

### Anomalias e previsão

- **Controle de processo.** A média móvel exponencial (EWMA) compara as janelas
  seguintes com as primeiras `baselineWindows` com dados. `lambda` pondera a observação
  recente e `sigmaMultiplier` ajusta o limite superior. Uma sequência de
  `sustainedWindows` violações indica `sustained_shift` (`warning`). Picos isolados
  geram `isolated_spike` (`watch`). Anexe o objeto `evidence` ao incidente.
- **Previsão.** Nas últimas janelas com dados, a probabilidade estimada é
  `(violações + 1) / (janelas + 2)`. `riskThreshold` define o corte de risco.
  Confira `nextWindowViolationProbability`, a severidade e o `backtest`
  histórico com calibração, `brierScore`, falsos positivos e falsos negativos.

Veja os [cálculos](../src/slo/slo.calculations.ts) e os [limites dos parâmetros](../src/slo/slo.validation.ts).
