# Execuções do OptiFlow

Com a [plataforma na porta 3103](../README.md#executar-localmente), abra um
terminal na raiz do OptiFlow. Em uma rede local confiável, permita que o
Prometheus alcance a API pela porta 3000.

```bash
nvm use
npm ci
OPTIFLOW_API_HOST=0.0.0.0 OPTIFLOW_SERVICE_NAME=optiflow-api OPTIFLOW_ENVIRONMENT=local npm run api
```

Crie uma execução no [console](http://localhost:3000) ou pela
[API](https://github.com/VarnerDamascenoJr/OptiFlow/blob/main/docs/api.md).
Em outro terminal, confira a métrica e o alvo. Espere `up = 1` após a coleta.

```bash
curl -fsS http://localhost:3000/metrics | grep optiflow_optimization_runs_total
curl -fsSG --data-urlencode 'query=up{job="optiflow-api"}' http://localhost:9090/api/v1/query
```

No [OptiFlow Execution](http://localhost:3001/d/oop-optiflow-execution),
filtre por estratégia e cenário. Compare status, fila, duração, custo,
distância, atraso e pedidos sem alocação. Para uma execução específica,
busque `optimization_run_id` ou `correlation_id` nos logs JSON do OptiFlow.
