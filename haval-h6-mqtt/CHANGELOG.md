# Changelog
## [Não lançado]
### Consertado
- Quando a primeira leitura de status falha na inicialização, ela é repetida e, se nenhum veículo responder, a inicialização é refeita no ciclo seguinte. Antes, os botões ficavam sem efeito até reiniciar o add-on.

## [1.1.1] - 2026-12-30
### Adicionado
- Sliders MQTT Discovery para a temperatura do A/C (17–31 °C) e a duração do A/C e do purificador (5–30 min), com persistência via MQTT retain e isolamento por VIN (#28, #35, com base no #31). Contribuição de @ericardobr e @zeusalex.
- Purificador de ar (código `0x0C`): com o switch `Usar purificador de ar` ligado, o botão `Ativação do ar condicionado` liga o purificador no lugar do A/C.
- Modelo de dashboard: controle único do A/C e do purificador, exibido somente com o veículo trancado.
- Validação local do formato do PIN (6 dígitos) na inicialização e tratamento explícito dos códigos de PIN (`308013`, `308002`, `308011`) no retorno de comandos remotos com instrução objetiva (`Configurações do carro -> PIN`).
- Inclusão dos carimbos de satélite da GWM (`gps_acquisition_time` e `gps_acquisition_epoch_ms`) nos atributos do `device_tracker` e criação da entidade de timestamp `sensor...horario_de_aquisicao_gps` (`device_class: timestamp`).

### Modificado
- O A/C passa a usar os valores dos sliders. O padrão continua em 18 °C por 15 minutos e, depois de alterados, os últimos valores usados são mantidos.
- README: controles no relógio adicionados direto pelo aplicativo do Home Assistant, no lugar das ações do iOS, removidas do aplicativo na versão 2026.7.

### Consertado
- Modelo de dashboard: a `Temperatura da cabine` só aparece quando o veículo informa esse dado (#29).
- Desligamento seguro do ar-condicionado com envio explícito de `switchOrder: "2"` e `operationTime: "0"`, pelo novo botão `Desligar ar condicionado`, que também desliga o purificador. O botão `Ativação do ar condicionado` continua somente ligando.
- `Estado do Controle de Carga` só fica ligado quando o veículo está de fato carregando (`Estado da Carga` igual a 1). Antes, podia ficar ligado com o veículo aguardando a recarga.
- O aviso de revisão não aparece mais antes dos 11.000 km e passa a aparecer nos múltiplos exatos de 12.000 km (#30, #32). Contribuição de @zeusalex.

### Segurança
- O registro do add-on não mostra mais o e-mail e o chassi completos.
- Dependências `axios`, `follow-redirects` e `ws` atualizadas, corrigindo as vulnerabilidades apontadas pelo `npm audit`.

## [1.1.0] - 2026-12-26
### Adicionado
- Telemetria em tempo real (opcional) pelo broker MQTT da GWM, ativada com a nova configuração `gwm_mqtt_enabled` (padrão `false`). Com ela ativa, a consulta HTTP periódica fica suspensa enquanto a conexão estiver ativa, com uma reconciliação a cada ~4 horas sem mensagens, e volta automaticamente ao `refresh_time` se a conexão cair. Contribuição de @ericardobr (#41).
- Sensor de diagnóstico `Modo de Telemetria` (`mqtt` ou `http`).
- Renovação preventiva do token de acesso quando `gwm_mqtt_enabled` está ativo.
- README: verificação por e-mail (OTP), conta exclusiva para a integração e telemetria em tempo real.

### Modificado
- O endereço atual passa a ser consultado no máximo uma vez por minuto e somente quando o veículo muda de posição.

### Consertado
- Com a telemetria em tempo real ativa, uma falha na reconciliação HTTP é repetida no intervalo de `refresh_time`, e não somente após outras ~4 horas.
- Uma mensagem em espera não sobrescreve mais dados mais novos obtidos por HTTP ou após um comando remoto.

## [1.0.11] - 2026-11-28
### Consertado
- Atualização do cabeçalho `User-Agent` de `okhttp/4.9.3` para `Dart/3.3 (dart:io)` em `APP_HEADERS`, corrigindo o bloqueio `HTTP 418` (CloudWAF) em `POST /app-api/api/v2.0/userAuth/loginWithPassword`.
- Rotação do perfil de assinatura para My GWM Brasil `1.4.3` (`appKey`/`appSecret` em `signing.js` e `cver: "1.4.3"` em `carConnector.js`), corrigindo o erro `607007` (#38).
- Preservação de `refreshToken` com pausa efetiva de 5 minutos (`_authBlockedUntil`) quando `refreshSession()` recebe códigos de recusa de assinatura (`607007`, `607012`, `607099`) ou `HTTP 418`, evitando perda de sessão e fallback imediato para login com senha.
- Sanitização de respostas HTML/CloudWAF nos logs de erro HTTP (`formatHttpError`), exibindo apenas o resumo e o `Event ID`.

## [1.0.10] - 2026-11-24
### Consertado
- Eliminação do reenvio automático de OTP (`getVerifyCode`) a cada 5 minutos e do polling contínuo de `loginWithPassword` enquanto a verificação de dispositivo (`308103`) está pendente, evitando bloqueio temporário por rate limit na GWM.
- Validação do retorno de `getVerifyCode` (registrando `code` e `description` em `WARNING`) com pausa de 30 minutos em caso de rejeição pelo gateway.
- Priorização do arquivo `/config/haval_h6_verify_code.txt` sobre um código antigo mantido em `gwm_verify_code`, além do descarte de códigos rejeitados ou já consumidos em `checkVerifyCode` para impedir loops de tentativa.
- Vinculação da sessão persistida à conta configurada (`sessionAccount`), limpando tokens, estado de OTP e regenerando `deviceid` automaticamente ao trocar `gwm_username` (ex.: migração para conta compartilhada).
- Limpeza do cache de `headers` em memória ao invalidar a sessão (`clearStoredSession`) e aplicação de cooldown de 5 minutos após `607501` ou falha de login, além da remoção de `refreshToken` recusado definitivamente pela API.
- Proteção do retry de `runStartup()` em `updateState()` com `try/catch` e validação única do broker MQTT na inicialização.

## [1.0.9] - 2026-11-19
### Adicionado
- Assinatura de requisições exigida pelo gateway GWM Brasil (`gwm-auth-*` / `signing.js`, atribuído sob licença MIT a `moryoav/ha-gwm-ev` em `THIRD_PARTY_NOTICES.md`).
- Suporte ao fluxo de verificação por e-mail (OTP / código `308103`) com campo opcional `gwm_verify_code` na configuração do add-on e suporte a leitura via `/config/haval_h6_verify_code.txt`.
- Persistência de sessão (`accessToken`, `refreshToken`, `gwId`, `deviceid`) em `/config/haval_h6_mqtt_storage` com renovação automática via `/refreshToken`.

### Consertado
- Migração do login para o endpoint móvel v2.0 (`br-h5-gateway.gwmcloud.com/app-api/api/v2.0/userAuth/loginWithPassword`), corrigindo os erros `607012`, `HTTP 418` e `570062`.
- Envio da cadeia completa de certificados mTLS (folha + intermediário) no gateway veicular (`br-app-gateway.gwmcloud.com`).
- Eliminação de polling duplicado em `getLastStatus` e recuperação resiliente em falhas transitórias de inicialização.

## [1.0.8] - 2026-08-27
## Modificado
- Atualização temporária do tempo de atualização (refresh_time) para 5 segundos durante 1 minuto após a execução bem-sucedida de um comando remoto (ActionableAndLink).
- Substituído o repositório do bar-card por uma opção com manutenção. Isto não afeta instalações existentes, no entanto é uma recomendação remover o card atual e substituí-lo no HACS.
- Alterado o device class do sensor de nível de combustível para `volume_storage`.

### Segurança
- Atualizações de dependências.

## [1.0.7] - 2026-05-10
## Adicionado
- Nova configuração para definir o nível de log entre INFO, DEBUG e ERROR.

### Consertado
- Tratamento para verificar se o valor dos campos antes de compor a mensagem de status.

## [1.0.6] - 2026-04-24
## Consertado
- Tratamento para verificar se o valor do campo de pressão dos pneus é um número antes de aplicar a fórmula de conversão.

### Segurança
- Atualizada a versão do Axios.

## [1.0.5] - 2026-04-05
## Consertado
- Arquivo `HomeAssistant_Dashboard_GWM.yaml` ajustado para adicionar configuração ao card "custom:map-card" para remover mensagens de uso incorreto.
- Tratamento do histórico de recargas para exibir a data corretamente.
- Tratamento para exibir o endereço atual corretamente.

## Modificado
- Retenção de mensagens para persistir informações de estado dos veículos.

## [1.0.4] - 2026-02-19
## Adicionado
- Nova entidade `sensor.gwmbrasil_{chassis}_endereco_atual` com o endereço aproximado com base na latitude/longitude.
- Adicionada informação de endereço com a nova entidade `sensor.gwmbrasil_{chassis}_endereco_atual`.
- Adicionada informação de tipo de motor com a nova entidade `sensor.gwmbrasil_{chassis}_tipo_de_motor`.
- Adicionada visualização em 3D do veículo no arquivo `HomeAssistant_Dashboard_GWM.yaml`, tal qual disponível no site da GWM Brasil.

## Consertado
- Dockerfile ajustado.

## Modificado
- Alterada a lógica para as mensagens de status usadas pela entidade `sensor.gwmbrasil_{chassis}_status_message`. Motivo: mensagens acima de 255 caracteres não podem ser tratadas pelo MQTT.
- 🚨⚠ BREAKING CHANGE: Dashboard modificado o tratamento para mensagens de status diretamente em `HomeAssistant_Dashboard_GWM.yaml` para exibição.
- Arquivo `HomeAssistant_Dashboard_GWM.yaml` ajustado para não exibir informação da bateria de 12v para modelos Haval H6 ano 2026 em diante.
- Removidas configurações não utilizadas.

### Segurança
- Atualizada a versão do Axios.

## [1.0.3] - 2026-02-04
## Consertado
- Correção para criar a entidade `select.gwmbrasil_veiculos_registrados` na inicialização do add-on.

## Modificado
- Alterada retenção de mensagens para evitar entidades que não devam ser mantidas.

## [1.0.2] - 2025-12-24
## Consertado
- Arquivo `HomeAssistant_Dashboard_GWM.yaml` ajustado para arrumar o link para a aba de controles e exibição da mensagem de status. Esta atualização é manual e o dashboard não é atualizado automaticamente.
- Mensagem de status poderia gerar erro ao ler valores inexistentes.
- Ajustada a lógica para exibição da mensagem de PIN não configurado para comandos remotos.

## Modificado
- Mensagem de tempo de carregamento exibe tempo em horas e não mais somente em minutos.

## [1.0.1] - 2025-12-22
## Adicionado
- Novos comandos para ligar/desligar o carro, abrir/fechar portas, vidros, teto-solar e porta-malas.
- Blueprint de automações controles para Apple Watch e para criar um controle genérico para habilitar a painel de gestão de energia e o filtro utilizado na aba de mapa.
- Adicionados controle de estado para os sensores em `map.js`.
- Custom card `auto-entities` necessário para exibição do mapa de rastreamento.

## Consertado
- Ajustada integração MQTT para utilizar `default_entity_id` ao invés de `object_id`.

## Modificado
- Atualizado o arquivo `README.md` com instruções de configuração revisadas.
- Todas as entidadades são agora vinculadas à um dispositivo MQTT e agrupadas no Home Assistant.
- Aba de mapa nativa e dinânica com base no veículo selecionado no arquivo `HomeAssistant_Dashboard_GWM.yaml`.
- Arquivo `axios.js` substituído por `carConnector.js` para acesso aos serviços com integração revisada e melhorada.
- Novo banner com todos os veículos GWM.
- Melhorias gerais de código.

## Removido
- Opção de dashboard `HomeAssistant_Dashboard_GWM_Mapa.yaml` removida, mantendo somente `HomeAssistant_Dashboard_GWM.yaml`.

## [0.0.21] - 2025-06-08
## Adicionado
- Adicionados exemplos de automação com Node-RED e instruções de instalação ao `README.md`.
- Adicionada nova opção de dashboard com o arquivo `HomeAssistant_Dashboard_GWM_Mapa.yaml`, contendo mapa de rastreamento com filtro de data.
- Alterado o tópico de comando para ser o mesmo de status das entidades e atualizar o valor quando alterado na UI (Exemplo: SELECT).
- Adicionados novos valores de mapeamento de uso específico para os modelos Tank.

### Consertado
- Controle de token de autenticação inicial para evitar cache entre contas quando há a troca de usuários nas configurações.

### Modificado
- Modificado o nome do arquivo `HomeAssistant_Dashboard_Haval.yaml` para `HomeAssistant_Dashboard_GWM.yaml`.
- Atualizados os arquivos `HomeAssistant_Dashboard_GWM.yaml` e `HomeAssistant_Dashboard_GWM_Mapa.yaml` para adicionar entidades específicas para os modelos Tank.
- Atualizado o arquivo `map.js` para incluir itens exclusivos aos modelos Tank.
- Melhorias gerais de código.

## [0.0.20] - 2025-04-25
### Adicionado
- Implementado o método `getChargingLogs` no arquivo `axios.js` para obter os registros de carregamento do veículo.
- Adicionado o painel para histórico de carregamento no arquivo YAML do dashboard do Home Assistant, atualizando o arquivo `HomeAssistant_Dashboard_Haval.yaml`.
- Adicionado botão no aplicativo Home Assistant Companion para interromper o carregamento no `README.md`.
- Adicionado botão `button.gwmbrasil_{chassis}_historico_de_carregamento` para atualizar o histórico de carregamentos como um atributo de `sensor.gwmbrasil_{chassis}__estado_de_carga_soc`.
- Adicionado novo custom card necessário para o histórico de carregamento: `havaleiros-charging-hist-card`.

### Modificado
- Melhorado o módulo MQTT para lidar com ações relacionadas aos registros de carregamento.
- Atualizado o arquivo `map.js` para incluir item acionável para os registros de carregamento.
- Melhorada a explicação sobre o que é o Home Assistant e como adicionar repositórios no HACS no `README.md`..
- Atualizadas imagens de exemplo no `README.md`.

## [0.0.19] - 2025-04-10

## Adicionado
- Novo atributo para o device tracker `Potência do sinal de rede móvel`.

### Consertado
- Corrigida a chamada para listagem de veículos na conta vinculada.

## [0.0.18] - 2025-03-17

### Adicionado
- Autonomia total para veículos PHEV no dashboard, somando a autonomia EV e a autonomia à combustão.

### Consertado
- Atualizado arquivo `HomeAssistant_Dashboard_Haval.yaml` para exibir somente as entidades de acordo com o modelo do veículo (HEV, PHEV, BEV).

### Modificado
- Entidades são criadas por padrão, mesmo quando não utilizadas por um veículo, revertendo o que havia sido implementado na release `0.0.10`. Motivo: compatibilidade entre tipos de veículos para correta exibição do dashboard.
- Adicionada a instrução no `README.md` para utilizar a versão `1.3.7-beta.1` do `config-template-card`.

## [0.0.17] - 2025-03-16

### Adicionado
- ⚡Novo botão que ao ser acionado, gera um agendamento de carregamento para os próximos 5 minutos, de forma a liberar o bocal de carregamento para modelos Haval H6 PHEV34 e Haval H6 GT que após a atualização de software do OBC (_Onboard Charger_) para ativação do V2L não podem mais liberar o bocal de carregamento para retirada do plug do wallbox ou carregador DC antes da carga em 100% da bateria. Esta é uma solução paliativa tendo em vista que a GWM não provê outra forma que não o agendamento da recarga no veículo, no aplicativo ou utilizar o mecanismo de emergência, a corda na caixa de roda. Relacionado ao post no app [My GWM](https://shorturl.at/fvxoq).

### Consertado
- Funcionamento do botão de acionamento do ar condicionado. Após release `0.0.14` ocorria falha no acionamento por falta do número de chassis a ser utilizado.

### Modificado
- Parâmetro de configuração `MQTT_USER` é agora opcional.
- Atualizado arquivo `HomeAssistant_Dashboard_Haval.yaml` para adicionar o botão `button.gwmbrasil_{chassis}_interromper_carregamento` quando o estado da carga for _Carregando_.

## [0.0.16] - 2025-03-12

### Adicionado
- Adicionado passo de inicialização do add-on para remover entidades obsoletas, anteriormente executado antes do registro de cada entidade, o que gerava o efeito colateral de não remover entidades previamente criadas e que não sejam mais reportadas na API.

### Consertado
- Atualizado o arquivo `README.md` com o nome correto das configurações.

### Modificado
- 🚨⚠ BREAKING CHANGE: Alteradas as variáveis de configuração de `haval_*` para `gwm_*`. _ATENÇÃO: será necessário atualizar as variáveis de configuração antes de iniciar o add-on._
- Atualizado arquivo `HomeAssistant_Dashboard_Haval.yaml` para atualização automática do dashboard após mudança de valores das entidades. Dashboard somente exibirá entidades que existirem, omitindo entidades específicas dos modelos PHEV quando um veículo HEV estiver selecionado.

## [0.0.15] - 2025-03-10

### Adicionado
- Tradução em `en` e `pt-BR` para as configurações do add-on no Home Assistant.

### Modificado
- Alteração de nome de exibição da integração para abarcar demais veículos da marca GWM.
- Atualizado arquivo `HomeAssistant_Dashboard_Haval.yaml` para corrigir a exibição do botão de acionamento do ar condicionado quando o carro está desligado.

### Segurança
- Atualizada a versão do Axios.

## [0.0.14] - 2025-03-07

### Adicionado
- Alterações nos sensores para permitir o uso em coleta de estatísticas.
- Adicionada caixa de seleção de veículo `select.gwmbrasil_veiculos_registrados` para usuários que possuam mais de um veículo cadastrado no aplicativo My GWM.

### Modificado
- Nova versão do `HomeAssistant_Dashboard_Haval.yaml` com melhorias e agora sem a necessidade de ajustes manuais, tendo comportamento dinâmico de acordo com o veículo selecionado. _ATENÇÃO: Para a controle de comandos via relógio inteligente, ainda é necessário configurar o chassis manualmente, conforme descrito no `README.md`_.
- Atualizado `README.md` para adicionar os custom cards `config-template-card` para permitir o comportamento dinâmico do dashboard, `lovelace-collapsable-cards` para esconder o mapa e `mini-graph-card` para exibir gráficos de pressão e temperatura dos pneus.
- Alteração do prefixo de todas as entidades de, por exemplo, `sensor.haval_*` para `sensor.gwmbrasil_*`. _Todas as entidades antigas serão removidas e os históricos serão perdidos_.
- Alteração do sensor `Autonomia HEV` para `Autonomia EV`. Se utiliza um dashboard personalizado, atualize o nome do sensor.

### Consertado
- Melhorias e correções de bugs.

## [0.0.13] - 2024-11-27
- Adicionado sensor para indicar se o carro está ligado ou desligado: `sensor.gwmbrasil_*_estado_do_motor`
- Atualizado o arquivo `README.md` com instruções de configuração revisadas.
- Alteração na execução de comandos.
- Tratamento de exceções que poderiam causar a finalização abrupta do add-on em caso de erro de leitura aos dados do veículo.
- Modificado o painel lovelace para adicionar a opção de acionamento temporário do ar-condicionado. Disponível somente quando o veículo está desligado, trancado e o ar-condicionado desligado.
- Ajuste na exibição das imagens de status do veículo para remover bordas e fundo.

## [0.0.12] - 2024-09-26
- Atualizado o arquivo `README.md` para adicionar custom cards.
- Adicionada opção de acionar o ar condicionado por 15 minutos, em 18 graus.
- Modificado o painel lovelace para adicionar opção de reduzir a visualização das entidades nos cards.
- Remoção do log por ciclo para evitar overflow.
- Parâmetro de configuração alterado de [`refresh_minutes`] para [`refresh_time`], agora com configuração em segundos ao invés de minutos. Mínimo de 5 segundos.
- Adicionado botão para acionamento temporário do ar condicionado para ser utilizado em relógios inteligentes. *Veja o `README.md` para mais informações*.

## [0.0.11] - 2024-06-16
- Ajuste nos códigos das portas que estavam invertidos.
- Remove as entidades antes de registrá-las para garantir que o tópico de estado estará correto.
- Tradução do arquivo `CHANGELOG.md`.

## [0.0.10] - 2024-06-14
- Substituição dos sensores por `binary_sensors` para portas e renomeação deles.
- *Alerta*: Renomear sensores fará com que alguns sensores anteriores fiquem indisponíveis, e quaisquer dashboards personalizados devem ser atualizados.
- Novo Dashboard para Home Assistant. *Veja o `README.md` para mais informações*.
- Adição de ícones para sensores sem `device_class` e `binary_sensors`.
- Entidades são criadas apenas se o valor relacionado existir na resposta da API.
- Adição de uma opção de configuração para desativar o `device_tracker`.
- Removidas as configurações para unidade de pressão e caminho de dados.

## [0.0.9] - 2024-06-11
- Correção de bug: Corrigir valor numérico não tratado da API ao criar atributos do device tracker.
- Correções no arquivo `map.js`.

## [0.0.8] - 2024-06-10
- Atributos relacionados a ar-condicionado, portas e posição das janelas movidos de atributos do device tracker para sensores independentes.
- `README.md` atualizado para adicionar a informação sobre a configuração oculta de senha MQTT.

## [0.0.7] - 2024-06-10
- Adicionada entidade `device_tracker` e atributos.
- Modificado o arquivo `map.js` para segregar sensores, atributos e itens não utilizados.
- Adicionados os métodos [`sendMqtt`], [`registerDeviceTracker`] e [`sendDeviceTrackerUpdate`] ao `mqtt.js`.
- Atualizado o `index.js` para atualizar informações relacionadas ao `device_tracker` e seus atributos.

## [0.0.6] - 2024-06-03
- Versão inicial consolidada por @paulovitin