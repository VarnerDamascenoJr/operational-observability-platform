# Correlação e telemetria

## Da requisição aos logs

Com a [API local](../README.md#executar-localmente) na porta 3103 e o OTLP ativo,
gere uma transação normal, uma lenta e uma falha simulada.

```bash
api=http://localhost:3103
curl -i "$api/demo/transactions?delayMs=10&asyncMs=5"
curl -i "$api/demo/transactions?dependency=slow"
curl -i "$api/demo/transactions?dependency=unavailable"
```

As duas primeiras chamadas retornam 200. A segunda simula pelo menos 500 ms
de espera. A terceira retorna 503 sem chamar uma dependência real. Guarde o
`traceId` de uma das duas últimas chamadas. Para ver as taxas no Grafana,
repita a sequência após 15 segundos e aguarde a próxima coleta do Prometheus.

1. No [painel técnico](http://localhost:3001/d/oop-service-technical), filtre os
   últimos 30 minutos por `operational-observability-platform`, ambiente
   `development` e rota `/demo/transactions`. Compare volume, erros 5xx e p95.
2. No [painel de transações](http://localhost:3001/d/oop-demo-business), confira
   sucessos, falhas, degradação e duração no mesmo período.
3. Preencha `trace_id` e abra o Tempo. Compare os spans `demo.async_step` e
   `demo.external_dependency`. Aguarde a decisão de amostragem antes de buscar.
4. No Explore, selecione Loki. Substitua o valor pelo ID copiado.

```logql
{service_name="operational-observability-platform"} | trace_id="4bf92f3577b34da6a3ce929d0e0e4736"
```

O [exportador da demo](../src/observability/otlp.ts) envia texto com metadados.
Filtre também por `correlation_id` ou `transaction_id`. Se um painel ou atalho
usar `| json` e retornar `JSONParserErr`, use a consulta acima diretamente.
O `request_id` aparece no log local da API. A retenção configurada para logs,
traces e métricas é de 24 horas.

## Identificadores

| Entrada            | Campo no log     | Escopo                                          |
| ------------------ | ---------------- | ----------------------------------------------- |
| `X-Request-ID`     | `request_id`     | Uma tentativa HTTP                              |
| `X-Correlation-ID` | `correlation_id` | Jornada entre serviços e mensagens              |
| `X-Transaction-ID` | `transaction_id` | Operação de negócio, inclusive novas tentativas |
| `traceparent`      | `trace_id`       | Trace W3C, quando disponível                    |

A API devolve os três primeiros cabeçalhos. Aceita de 1 a 128 caracteres ASCII,
começando por letra ou dígito e permitindo também `._:-` nas posições seguintes.
Valores ausentes, duplicados ou inválidos recebem um UUID com prefixo `req_`,
`corr_` ou `txn_`. A demo reutiliza o trace de um `traceparent` válido ou cria
outro e devolve `traceparent`. A API ignora `X-Trace-ID`.

Os logs locais incluem `service_name`, `environment`, nível, horário e mensagem.
Em desenvolvimento, a API formata a saída para leitura. Nos demais ambientes,
emite JSON. Evite credenciais, cabeçalhos completos e dados sensíveis.
Consulte a [convenção do portfólio](https://github.com/VarnerDamascenoJr/OptiFlow/blob/main/docs/observability.md#correlação).

## Amostragem de traces

O [Collector](../observability/otel-collector/config.yaml) espera **5 segundos**
após o primeiro span. Seleciona traces com um span em `ERROR` ou duração de
pelo menos **500 ms** e amostra **10%** dos demais. Um erro apenas no log
não ativa a regra. Logs e métricas seguem outros pipelines. Use métricas para
calcular volumes e taxas.

A decisão considera os spans recebidos até então. Atrasos, reinícios e pressão
de memória podem causar perdas. O limite é de 10.000 traces pendentes e 50.000
decisões em cache por resultado. Com réplicas, envie todos os spans de cada
trace à mesma instância.

### Alterar a política local

O PostgreSQL guarda a política desejada. Consulte a revisão antes de enviar
os dois valores inteiros, de 1 a 3.600.000 ms e de 0 a 100%. A regra de erro
permanece ativa.

```bash
api=http://localhost:3103
revision=$(curl -fsS "$api/sampling/policy" | jq -er '.policy.revision')
curl -i -X PUT "$api/sampling/policy" -H 'Content-Type: application/json' \
  -d "{\"revision\":$revision,\"latencyThresholdMs\":750,\"healthySamplingPercentage\":20}"
```

Em caso de 409, releia a revisão antes de tentar novamente. A resposta
`application: "manual"` indica que a API só salvou os valores.

**Aplicar interrompe a ingestão e descarta traces pendentes.** Com `flock`,
`curl` e `jq`, o [script](../scripts/apply-sampling-policy.sh) valida a configuração,
confere a revisão, recria o Collector e verifica se está pronto.

```bash
SAMPLING_API_URL=http://localhost:3103 bash scripts/apply-sampling-policy.sh
```

Para manter a revisão aplicada, use
`docker compose -f docker-compose.yml -f .local/sampling/compose.json up -d`.
O Compose padrão usa as regras do repositório. Para restaurá-las, execute
`docker compose up -d --force-recreate otel-collector`. Para desativar a
amostragem, remova `tail_sampling` do pipeline de traces e recrie o Collector.
Confira novos traces, erros de exportação e `otelcol_processor_tail_sampling_*`.

## Falhas e recuperação

Os comandos abaixo criam projetos Compose temporários com portas próprias.
Eles removem os recursos de teste ao terminar.

| Comando                              | Durante a falha                                                                                                              | Após o reinício                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `npm run test:collector-outage`      | A demo mantém 200 e 503 e registra falhas OTLP. O exportador tenta uma vez, com limite de 1 s.                               | Novos traces e logs chegam. O trace perdido fica sem reenvio.                        |
| `npm run test:postgres-outage`       | A API ativa retorna 503 em `/health` e 500 na política. Demo e métricas HTTP continuam disponíveis. Uma nova API não inicia. | A mesma API volta a responder, preserva a política anterior e aceita novas escritas. |
| `npm run measure:telemetry-recovery` | Envia cinco amostras antes, cinco durante e cinco depois da parada do Collector.                                             | Consulta Tempo, Loki e Prometheus e grava o relatório.                               |

O teste do banco requer GNU `timeout`. A medição gera um 503 intencional por
amostra e envia uma métrica OTLP sintética diretamente ao Collector.
O [relatório](../scripts/measure-telemetry-recovery.mjs) fica em
`.local/telemetry-recovery.json` ou em `MEASUREMENT_OUTPUT`. No CI, procure
o artefato `telemetry-recovery-report`.

- `observed`, `notObserved` e `unknown` distinguem sinais encontrados, ausentes na janela e sem consulta válida. Com resultados desconhecidos, `notObservedFraction` fica nulo.
- A observação após a recuperação dura cerca de 20 s. O atraso inclui exportação, indexação, coleta e consultas. Compare `collectorReadyMs` com `firstAfterRestartMs`.
- O comando falha se algum sinal não aparecer ou se o Collector recusar métricas antes ou depois da parada. A confirmação OTLP não garante persistência. O teste não mede perda permanente nem capacidade sob carga.
