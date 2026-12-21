/**
 * CONFIGURAÇÕES DO PROJETO E DO GRUPO ECONÔMICO AUTORIZADO
 */
const GCP_PROJECT_ID = 'maga-bigdata';
const CONSOLIDATED_TABLE = 'maga-bigdata.crossborder_analytics.tb_painel_seller_diario';
const INTRADAY_TABLE = 'maga-bigdata.crossborder_analytics.tb_painel_seller_intraday';
const PANEL_TIMEZONE = 'America/Sao_Paulo';

const GROUP_DISPLAY_NAME = 'Central Cross Border - Magalu';
const ALLOWED_SELLERS = [
  'aliexpress', 'nocnocestadosunidos', 'nocnoceua', 'nocnocusa', 'nocnocasia',
  'nocnocpremiumasia', 'lojaoficialdashbynocnoc', 'alhamas', 'lohe',
  'skincentrick', 'lavidarosa', 'nocnocasiacbt', 'biggbrands',
  'calypsa', 'otcrx4u', 'gardenwed', 'esteemapparel', 'dvdstorespain'
];