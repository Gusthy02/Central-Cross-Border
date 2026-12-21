/**
 * QUERY COMPACTA DE LEITURA DOS CUBOS (ATUAL + COMPARATIVO DE PERÍODO ANTERIOR + BASE 90D FORECAST)
 */
function getCompactReadSql_() {
  return `
    WITH base_all AS (
      SELECT
        *,
        (ref_date BETWEEN @start_date AND @end_date) AS is_curr,
        (ref_date BETWEEN @prev_start_date AND @prev_end_date) AS is_prev,
        CASE @granularity
          WHEN 'MONTH' THEN FORMAT_DATE('%Y-%m', ref_date)
          WHEN 'WEEK'  THEN FORMAT_DATE('%Y-%m-%d', DATE_TRUNC(ref_date, WEEK(MONDAY)))
          ELSE FORMAT_DATE('%Y-%m-%d', ref_date)
        END AS period_bucket
      FROM \`${CONSOLIDATED_TABLE}\`
      WHERE seller_id IN UNNEST(@seller_ids)
        AND (
          (
            ref_date BETWEEN @prev_start_date AND @end_date
            AND record_type IN ('ORDERS', 'ORDERS_PROC', 'SALES_CAT', 'SALES_SKU', 'TRAFFIC', 'SLA', 'CANCEL', 'CANCEL_SKU', 'PROMO_CUBE', 'PROMO_SKU', 'PROFIT_FX')
          )
          OR (
            ref_date >= DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 3 DAY)
            AND record_type IN ('CATEGORY', 'ALERT_SKU', 'PROMO_ADHESION')
          )
        )
    ),
    base AS (
      SELECT *
      FROM base_all
      WHERE is_curr
         OR record_type IN ('CATEGORY', 'ALERT_SKU', 'PROMO_ADHESION')
    ),
    base_prev AS (
      SELECT *
      FROM base_all
      WHERE is_prev
        AND record_type IN ('ORDERS', 'ORDERS_PROC', 'TRAFFIC', 'SLA', 'CANCEL', 'PROMO_CUBE', 'PROFIT_FX')
    ),
    cat_ranked AS (
      SELECT
        seller_id,
        IF(
          ROW_NUMBER() OVER (PARTITION BY seller_id ORDER BY sessions_period DESC, active_skus DESC) <= 30,
          category_name,
          'Outras Categorias'
        ) AS cat_group,
        total_skus, active_skus, in_stock_skus, out_of_stock_active_skus,
        visited_skus, total_stock_units, sessions_period, avg_review_score
      FROM base
      WHERE record_type = 'CATEGORY'
    ),
    sales_cat_top AS (
      SELECT
        seller_id,
        COALESCE(category_name, 'Sem Categoria') AS category_name
      FROM base
      WHERE record_type = 'SALES_CAT'
      GROUP BY 1, 2
      QUALIFY ROW_NUMBER() OVER (PARTITION BY seller_id ORDER BY SUM(receita_liquida_descontos) DESC)
        <= IF(@granularity = 'MONTH', 15, 25)
    ),
    cancel_cat_top AS (
      SELECT
        seller_id,
        COALESCE(category_name, 'Sem Categoria') AS category_name
      FROM base
      WHERE record_type = 'CANCEL'
      GROUP BY 1, 2
      QUALIFY ROW_NUMBER() OVER (PARTITION BY seller_id ORDER BY SUM(gmv_bruto) DESC, SUM(sub_orders_count) DESC)
        <= IF(@granularity = 'MONTH', 12, 25)
    ),
    promo_cat_top AS (
      SELECT
        seller_id,
        COALESCE(category_name, 'Sem Categoria') AS category_name
      FROM base
      WHERE record_type = 'PROMO_CUBE'
      GROUP BY 1, 2
      QUALIFY ROW_NUMBER() OVER (PARTITION BY seller_id ORDER BY SUM(total_descontos) DESC)
        <= IF(@granularity = 'MONTH', 12, 20)
    ),
    promo_camp_top AS (
      SELECT
        seller_id,
        COALESCE(channel_grouping, 'Campanha Sem Nome') AS campaign_name
      FROM base
      WHERE record_type = 'PROMO_CUBE'
      GROUP BY 1, 2
      QUALIFY ROW_NUMBER() OVER (PARTITION BY seller_id ORDER BY SUM(total_descontos) DESC, SUM(gmv_bruto) DESC)
        <= IF(@granularity = 'MONTH', 15, 30)
    ),
    sales_sku_agg AS (
      SELECT
        seller_id,
        COALESCE(sales_channel, 'Outros') AS sales_channel,
        COALESCE(channel_grouping, sales_channel, 'Outros') AS sub_channel,
        COALESCE(category_name, 'Sem Categoria') AS category_name,
        sku,
        ANY_VALUE(SUBSTR(product_title, 1, 110)) AS product_title,
        CAST(SUM(orders_count) AS INT64) AS orders_cnt,
        CAST(SUM(units_sold) AS INT64) AS units_cnt,
        CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64) AS gmv_item,
        CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64) AS valor_venda
      FROM base
      WHERE record_type = 'SALES_SKU'
      GROUP BY seller_id, sales_channel, sub_channel, category_name, sku
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY seller_id
        ORDER BY valor_venda DESC, units_cnt DESC
      ) <= 45
    ),
    cancel_sku_agg AS (
      SELECT
        seller_id,
        current_step AS cancel_stage,
        COALESCE(category_name, 'Sem Categoria') AS category_name,
        sku,
        ANY_VALUE(SUBSTR(product_title, 1, 110)) AS product_title,
        sales_channel AS reason,
        CAST(SUM(sub_orders_count) AS INT64) AS tickets_cnt,
        CAST(SUM(units_sold) AS INT64) AS units_cnt,
        CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64) AS gmv_est
      FROM base
      WHERE record_type = 'CANCEL_SKU'
      GROUP BY seller_id, cancel_stage, category_name, sku, reason
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY seller_id
        ORDER BY units_cnt DESC, gmv_est DESC
      ) <= 35
    ),
    promo_sku_agg AS (
      SELECT
        seller_id,
        COALESCE(current_step, 'Campanha (% OFF)') AS promo_type,
        COALESCE(customer_state, 'Ativo') AS order_status,
        COALESCE(sales_channel, 'Outros') AS sales_channel,
        COALESCE(channel_grouping, 'Campanha Sem Nome') AS campaign_name,
        COALESCE(category_name, 'Sem Categoria') AS category_name,
        sku,
        ANY_VALUE(SUBSTR(product_title, 1, 110)) AS product_title,
        CAST(SUM(orders_count) AS INT64) AS orders_cnt,
        CAST(SUM(units_sold) AS INT64) AS units_cnt,
        CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64) AS promo_gmv,
        CAST(ROUND(SUM(total_descontos), 2) AS FLOAT64) AS discount_val,
        CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64) AS rebate_val,
        CAST(ROUND(SUM(sum_promised_days_deliv), 2) AS FLOAT64) AS seller_cost_val
      FROM base
      WHERE record_type = 'PROMO_SKU'
      GROUP BY seller_id, promo_type, order_status, sales_channel, campaign_name, category_name, sku
      QUALIFY ROW_NUMBER() OVER (
        PARTITION BY seller_id
        ORDER BY discount_val DESC, promo_gmv DESC
      ) <= 45
    ),
    forecast_daily_agg AS (
      SELECT
        FORMAT_DATE('%Y-%m-%d', ref_date) AS ref_date_str,
        seller_id,
        CAST(SUM(IF(record_type = 'ORDERS_PROC', sub_orders_count, 0)) AS INT64) AS proc_orders,
        CAST(SUM(IF(record_type = 'ORDERS', sub_orders_count, 0)) AS INT64) AS capt_orders,
        CAST(SUM(IF(record_type = 'TRAFFIC', sessions_count, 0)) AS INT64) AS sessions_cnt,
        CAST(SUM(IF(record_type = 'ORDERS_PROC' AND COALESCE(current_step, '') != 'Cancelado', sub_orders_count, 0)) AS INT64) AS proc_orders_active,
        CAST(ROUND(SUM(IF(record_type = 'ORDERS_PROC' AND COALESCE(current_step, '') != 'Cancelado', gmv_bruto, 0)) * 100) AS INT64) AS proc_gmv_active_cents,
        CAST(ROUND(SUM(IF(record_type = 'ORDERS_PROC', gmv_bruto, 0)), 2) AS FLOAT64) AS proc_gmv,
        CAST(ROUND(SUM(IF(record_type = 'ORDERS', gmv_bruto, 0)), 2) AS FLOAT64) AS capt_gmv,
        CAST(ROUND(SUM(IF(record_type = 'PROMO_CUBE' AND COALESCE(device_category, 'Ativo') = 'Ativo', receita_liquida_descontos, 0)), 2) AS FLOAT64) AS rebate_val,
        CAST(ROUND(SUM(IF(record_type = 'PROFIT_FX' AND COALESCE(current_step, 'Ativo') = 'Ativo', receita_liquida_descontos, 0)), 2) AS FLOAT64) AS profit_comm_brl
      FROM \`${CONSOLIDATED_TABLE}\`
      WHERE seller_id IN UNNEST(@seller_ids)
        AND ref_date >= DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 90 DAY)
        AND record_type IN ('ORDERS', 'ORDERS_PROC', 'TRAFFIC', 'PROMO_CUBE', 'PROFIT_FX')
      GROUP BY 1, 2
    )

    SELECT
      'META' AS slice_type, CAST(NULL AS STRING) AS ref_date, seller_id,
      ANY_VALUE(seller_name) AS seller_name,
      FORMAT_TIMESTAMP('%d/%m/%Y às %H:%M', MAX(batch_updated_at), 'America/Sao_Paulo') AS dim_1,
      CAST(NULL AS STRING) AS dim_2, CAST(NULL AS STRING) AS dim_3,
      CAST(NULL AS INT64) AS i1, CAST(NULL AS INT64) AS i2, CAST(NULL AS INT64) AS i3, CAST(NULL AS INT64) AS i4,
      CAST(NULL AS INT64) AS i5, CAST(NULL AS INT64) AS i6, CAST(NULL AS INT64) AS i7, CAST(NULL AS INT64) AS i8,
      CAST(NULL AS FLOAT64) AS f1, CAST(NULL AS FLOAT64) AS f2, CAST(NULL AS FLOAT64) AS f3, CAST(NULL AS FLOAT64) AS f4
    FROM base
    GROUP BY seller_id

    UNION ALL

    SELECT
      'PREV_META', FORMAT_DATE('%Y-%m-%d', MIN(ref_date)), 'ALL', FORMAT_DATE('%Y-%m-%d', MAX(ref_date)),
      CAST(NULL AS STRING), CAST(NULL AS STRING), CAST(NULL AS STRING),
      COUNT(DISTINCT ref_date), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base_prev
    HAVING COUNT(DISTINCT ref_date) > 0

    UNION ALL

    SELECT
      'ORDERS_CUBE', period_bucket, seller_id,
      IF(@granularity = 'MONTH', COALESCE(sales_channel, 'Outros'), COALESCE(channel_grouping, sales_channel, 'Outros')),
      current_step, customer_state, sales_channel,
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(SUM(discounted_orders_count) AS INT64), CAST(SUM(free_shipping_orders_count) AS INT64),
      CAST(SUM(orders_with_deadline_count) AS INT64), CAST(SUM(sum_deadline_days) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base
    WHERE record_type = 'ORDERS'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'ORDERS_PROC_CUBE', period_bucket, seller_id,
      IF(@granularity = 'MONTH', COALESCE(sales_channel, 'Outros'), COALESCE(channel_grouping, sales_channel, 'Outros')),
      current_step, customer_state, sales_channel,
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(SUM(discounted_orders_count) AS INT64), CAST(SUM(free_shipping_orders_count) AS INT64),
      CAST(SUM(orders_with_deadline_count) AS INT64), CAST(SUM(sum_deadline_days) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base
    WHERE record_type = 'ORDERS_PROC'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PREV_ORDERS_CUBE', 'PREV', seller_id,
      IF(@granularity = 'MONTH', COALESCE(sales_channel, 'Outros'), COALESCE(channel_grouping, sales_channel, 'Outros')),
      current_step, customer_state, sales_channel,
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(SUM(discounted_orders_count) AS INT64), CAST(SUM(free_shipping_orders_count) AS INT64),
      CAST(SUM(orders_with_deadline_count) AS INT64), CAST(SUM(sum_deadline_days) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base_prev
    WHERE record_type = 'ORDERS'
    GROUP BY 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PREV_ORDERS_PROC_CUBE', 'PREV', seller_id,
      IF(@granularity = 'MONTH', COALESCE(sales_channel, 'Outros'), COALESCE(channel_grouping, sales_channel, 'Outros')),
      current_step, customer_state, sales_channel,
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(SUM(discounted_orders_count) AS INT64), CAST(SUM(free_shipping_orders_count) AS INT64),
      CAST(SUM(orders_with_deadline_count) AS INT64), CAST(SUM(sum_deadline_days) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base_prev
    WHERE record_type = 'ORDERS_PROC'
    GROUP BY 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'SALES_CAT_CUBE', b.period_bucket, b.seller_id,
      IF(sct.category_name IS NOT NULL, COALESCE(b.category_name, 'Sem Categoria'), 'Outras Categorias'),
      COALESCE(b.sales_channel, 'Outros'),
      IF(@granularity = 'MONTH', COALESCE(b.sales_channel, 'Outros'), COALESCE(b.channel_grouping, b.sales_channel, 'Outros')),
      COALESCE(b.customer_state, 'N/D'),
      CAST(SUM(b.orders_count) AS INT64), CAST(SUM(b.units_sold) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(b.gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(b.receita_liquida_descontos), 2) AS FLOAT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base b
    LEFT JOIN sales_cat_top sct
      ON b.seller_id = sct.seller_id
     AND COALESCE(b.category_name, 'Sem Categoria') = sct.category_name
    WHERE b.record_type = 'SALES_CAT'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'SALES_SKU', sales_channel, seller_id, category_name,
      sku, product_title, sub_channel,
      orders_cnt, units_cnt,
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      gmv_item, valor_venda, CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM sales_sku_agg

    UNION ALL

    SELECT
      'TRAFFIC_CUBE', period_bucket, seller_id, CAST(NULL AS STRING),
      channel_grouping, device_category, CAST(NULL AS STRING),
      CAST(SUM(sessions_count) AS INT64), CAST(SUM(unique_visitors_count) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base
    WHERE record_type = 'TRAFFIC'
    GROUP BY period_bucket, seller_id, channel_grouping, device_category

    UNION ALL

    SELECT
      'PREV_TRAFFIC_CUBE', 'PREV', seller_id, CAST(NULL AS STRING),
      channel_grouping, device_category, CAST(NULL AS STRING),
      CAST(SUM(sessions_count) AS INT64), CAST(SUM(unique_visitors_count) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base_prev
    WHERE record_type = 'TRAFFIC'
    GROUP BY seller_id, channel_grouping, device_category

    UNION ALL

    SELECT
      'SLA_CUBE', period_bucket, seller_id, CAST(NULL AS STRING),
      customer_state, sla_bucket, CAST(NULL AS STRING),
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(delivered_count) AS INT64),
      CAST(SUM(on_time_count) AS INT64), CAST(SUM(dispatched_count) AS INT64),
      CAST(SUM(transit_measured_count) AS INT64), CAST(SUM(tracking_filled_count) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(SUM(due_48h_open_count) AS INT64),
      CAST(ROUND(SUM(sum_promised_days_deliv), 2) AS FLOAT64), CAST(ROUND(SUM(sum_actual_days_deliv), 2) AS FLOAT64),
      CAST(ROUND(SUM(sum_dispatch_days), 2) AS FLOAT64), CAST(ROUND(SUM(sum_transit_days), 2) AS FLOAT64)
    FROM base
    WHERE record_type = 'SLA'
    GROUP BY period_bucket, seller_id, customer_state, sla_bucket

    UNION ALL

    SELECT
      'PREV_SLA_CUBE', 'PREV', seller_id, CAST(NULL AS STRING),
      customer_state, sla_bucket, CAST(NULL AS STRING),
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(delivered_count) AS INT64),
      CAST(SUM(on_time_count) AS INT64), CAST(SUM(dispatched_count) AS INT64),
      CAST(SUM(transit_measured_count) AS INT64), CAST(SUM(tracking_filled_count) AS INT64),
      CAST(SUM(overdue_open_orders_count) AS INT64), CAST(SUM(due_48h_open_count) AS INT64),
      CAST(ROUND(SUM(sum_promised_days_deliv), 2) AS FLOAT64), CAST(ROUND(SUM(sum_actual_days_deliv), 2) AS FLOAT64),
      CAST(ROUND(SUM(sum_dispatch_days), 2) AS FLOAT64), CAST(ROUND(SUM(sum_transit_days), 2) AS FLOAT64)
    FROM base_prev
    WHERE record_type = 'SLA'
    GROUP BY seller_id, customer_state, sla_bucket

    UNION ALL

    SELECT
      'CANCEL_CUBE', b.period_bucket, b.seller_id,
      IF(cct.category_name IS NOT NULL, COALESCE(b.category_name, 'Sem Categoria'), 'Outras Categorias'),
      b.current_step, b.customer_state, b.sales_channel,
      CAST(SUM(b.sub_orders_count) AS INT64), CAST(SUM(b.units_sold) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(b.gmv_bruto), 2) AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base b
    LEFT JOIN cancel_cat_top cct
      ON b.seller_id = cct.seller_id
     AND COALESCE(b.category_name, 'Sem Categoria') = cct.category_name
    WHERE b.record_type = 'CANCEL'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PREV_CANCEL_CUBE', 'PREV', b.seller_id,
      IF(cct.category_name IS NOT NULL, COALESCE(b.category_name, 'Sem Categoria'), 'Outras Categorias'),
      b.current_step, b.customer_state, b.sales_channel,
      CAST(SUM(b.sub_orders_count) AS INT64), CAST(SUM(b.units_sold) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(b.gmv_bruto), 2) AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base_prev b
    LEFT JOIN cancel_cat_top cct
      ON b.seller_id = cct.seller_id
     AND COALESCE(b.category_name, 'Sem Categoria') = cct.category_name
    WHERE b.record_type = 'CANCEL'
    GROUP BY 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'CANCEL_SKU', cancel_stage, seller_id, category_name,
      sku, product_title, reason,
      tickets_cnt, units_cnt,
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      gmv_est, CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM cancel_sku_agg

    UNION ALL

    SELECT
      'PROMO_CUBE', b.period_bucket, b.seller_id,
      IF(pct.category_name IS NOT NULL, COALESCE(b.category_name, 'Sem Categoria'), 'Outras Categorias'),
      COALESCE(b.current_step, 'Campanha (% OFF)'),
      IF(pcmp.campaign_name IS NOT NULL, COALESCE(b.channel_grouping, 'Campanha Sem Nome'), 'Outras Campanhas'),
      CONCAT(COALESCE(b.customer_state, 'N/D'), '||', COALESCE(b.sales_channel, 'Outros'), '||', COALESCE(b.device_category, 'Ativo')),
      CAST(SUM(b.orders_count) AS INT64), CAST(SUM(b.units_sold) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(b.gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(b.total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(b.receita_liquida_descontos), 2) AS FLOAT64), CAST(ROUND(SUM(b.sum_promised_days_deliv), 2) AS FLOAT64)
    FROM base b
    LEFT JOIN promo_cat_top pct
      ON b.seller_id = pct.seller_id
     AND COALESCE(b.category_name, 'Sem Categoria') = pct.category_name
    LEFT JOIN promo_camp_top pcmp
      ON b.seller_id = pcmp.seller_id
     AND COALESCE(b.channel_grouping, 'Campanha Sem Nome') = pcmp.campaign_name
    WHERE b.record_type = 'PROMO_CUBE'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PREV_PROMO_CUBE', 'PREV', b.seller_id,
      IF(pct.category_name IS NOT NULL, COALESCE(b.category_name, 'Sem Categoria'), 'Outras Categorias'),
      COALESCE(b.current_step, 'Campanha (% OFF)'),
      IF(pcmp.campaign_name IS NOT NULL, COALESCE(b.channel_grouping, 'Campanha Sem Nome'), 'Outras Campanhas'),
      CONCAT(COALESCE(b.customer_state, 'N/D'), '||', COALESCE(b.sales_channel, 'Outros'), '||', COALESCE(b.device_category, 'Ativo')),
      CAST(SUM(b.orders_count) AS INT64), CAST(SUM(b.units_sold) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(b.gmv_bruto), 2) AS FLOAT64), CAST(ROUND(SUM(b.total_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(b.receita_liquida_descontos), 2) AS FLOAT64), CAST(ROUND(SUM(b.sum_promised_days_deliv), 2) AS FLOAT64)
    FROM base_prev b
    LEFT JOIN promo_cat_top pct
      ON b.seller_id = pct.seller_id
     AND COALESCE(b.category_name, 'Sem Categoria') = pct.category_name
    LEFT JOIN promo_camp_top pcmp
      ON b.seller_id = pcmp.seller_id
     AND COALESCE(b.channel_grouping, 'Campanha Sem Nome') = pcmp.campaign_name
    WHERE b.record_type = 'PROMO_CUBE'
    GROUP BY 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PROMO_SKU', promo_type, seller_id, category_name,
      sku, product_title, CONCAT(campaign_name, '||', sales_channel, '||', order_status),
      orders_cnt, units_cnt,
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      promo_gmv, discount_val, rebate_val, seller_cost_val
    FROM promo_sku_agg

    UNION ALL

    SELECT
      'PROMO_ADHESION', COALESCE(current_step, '1. Ativa'), seller_id,
      CONCAT(COALESCE(sales_channel, 'Manual'), '||', COALESCE(category_name, 'Campanha (% OFF)')),
      COALESCE(channel_grouping, 'Campanha Sem Nome'), COALESCE(device_category, ''), COALESCE(primary_category, ''),
      CAST(COALESCE(total_skus, 0) AS INT64), CAST(COALESCE(active_skus, 0) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(COALESCE(avg_review_score, 0) AS FLOAT64), CAST(COALESCE(sum_promised_days_deliv, 0) AS FLOAT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base
    WHERE record_type = 'PROMO_ADHESION'

    UNION ALL

    SELECT
      'CATEGORY', CAST(NULL AS STRING), seller_id, CAST(NULL AS STRING), cat_group, CAST(NULL AS STRING), CAST(NULL AS STRING),
      CAST(SUM(total_skus) AS INT64), CAST(SUM(active_skus) AS INT64), CAST(SUM(in_stock_skus) AS INT64),
      CAST(SUM(out_of_stock_active_skus) AS INT64), CAST(SUM(visited_skus) AS INT64),
      CAST(SUM(total_stock_units) AS INT64), CAST(SUM(sessions_period) AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(
        SAFE_DIVIDE(
          SUM(COALESCE(avg_review_score, 0) * IF(avg_review_score IS NOT NULL, active_skus, 0)),
          NULLIF(SUM(IF(avg_review_score IS NOT NULL, active_skus, 0)), 0)
        ), 2
      ) AS FLOAT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM cat_ranked
    GROUP BY seller_id, cat_group

    UNION ALL

    SELECT
      'ALERT_SKU', CAST(NULL AS STRING), seller_id, CAST(NULL AS STRING), sku, SUBSTR(product_title, 1, 120), category_name,
      CAST(total_stock_units AS INT64), CAST(sessions_period AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64)
    FROM base
    WHERE record_type = 'ALERT_SKU'

    UNION ALL

    SELECT
      'FORECAST_DAILY', ref_date_str, seller_id, CAST(NULL AS STRING),
      CAST(NULL AS STRING), CAST(NULL AS STRING), CAST(NULL AS STRING),
      proc_orders, capt_orders, sessions_cnt,
      proc_orders_active, proc_gmv_active_cents, CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      proc_gmv, capt_gmv, rebate_val, profit_comm_brl
    FROM forecast_daily_agg

    UNION ALL

    SELECT
      'PROFIT_FX_CUBE', period_bucket, seller_id, COALESCE(sales_channel, 'Outros'),
      COALESCE(current_step, 'Ativo'), COALESCE(customer_state, 'N/D'), COALESCE(channel_grouping, 'BRL'),
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(ROUND(SUM(COALESCE(sum_dispatch_days, 0)) * 100) AS INT64),
      CAST(ROUND(SUM(COALESCE(total_descontos, 0)) * 100) AS INT64),
      CAST(ROUND(SUM(COALESCE(sum_actual_days_deliv, 0)) * 100) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_promised_days_deliv, 0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_transit_days, 0)), 2) AS FLOAT64)
    FROM base
    WHERE record_type = 'PROFIT_FX'
    GROUP BY 2, 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'PREV_PROFIT_FX_CUBE', 'PREV', seller_id, COALESCE(sales_channel, 'Outros'),
      COALESCE(current_step, 'Ativo'), COALESCE(customer_state, 'N/D'), COALESCE(channel_grouping, 'BRL'),
      CAST(SUM(sub_orders_count) AS INT64), CAST(SUM(units_sold) AS INT64),
      CAST(ROUND(SUM(COALESCE(sum_dispatch_days, 0)) * 100) AS INT64),
      CAST(ROUND(SUM(COALESCE(total_descontos, 0)) * 100) AS INT64),
      CAST(ROUND(SUM(COALESCE(sum_actual_days_deliv, 0)) * 100) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_promised_days_deliv, 0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_transit_days, 0)), 2) AS FLOAT64)
    FROM base_prev
    WHERE record_type = 'PROFIT_FX'
    GROUP BY 3, 4, 5, 6, 7

    UNION ALL

    SELECT
      'TARGET_PMT_CUBE',
      FORMAT_DATE('%Y-%m-%d', ref_date),
      seller_id,
      CAST(NULL AS STRING),
      COALESCE(current_step, 'Dia Regular'),
      COALESCE(sales_channel, 'Outros'),
      COALESCE(channel_grouping, 'OUTROS'),
      CAST(SUM(orders_count) AS INT64),
      CAST(SUM(sessions_count) AS INT64),
      CAST(ROUND(SUM(COALESCE(total_descontos, 0)) * 100) AS INT64),
      CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64), CAST(NULL AS INT64),
      CAST(ROUND(SUM(gmv_bruto), 2) AS FLOAT64),
      CAST(ROUND(SUM(receita_liquida_descontos), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_promised_days_deliv, 0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_actual_days_deliv, 0)), 2) AS FLOAT64)
    FROM \`${CONSOLIDATED_TABLE}\`
    WHERE seller_id IN UNNEST(@seller_ids)
      AND record_type = 'TARGET_PMT'
      AND ref_date BETWEEN LEAST(@start_date, DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 45 DAY), DATE_TRUNC(CURRENT_DATE('America/Sao_Paulo'), MONTH))
                       AND GREATEST(@end_date, LAST_DAY(CURRENT_DATE('America/Sao_Paulo'), MONTH))
    GROUP BY 2, 3, 5, 6, 7
  `;
}

/**
 * QUERY COMPACTA DE LEITURA INTRADAY (D0 + BASELINE D-1 E 4 SEMANAS + META PMT HOJE)
 * Lê a tabela leve tb_painel_seller_intraday (poucos KB) + 1 dia de TARGET_PMT.
 */
function getIntradayReadSql_() {
  return `
    WITH today_rows AS (
      SELECT *
      FROM \`${INTRADAY_TABLE}\`
      WHERE ref_date = CURRENT_DATE('America/Sao_Paulo')
        AND seller_id IN UNNEST(@seller_ids)
    ),
    baseline_rows AS (
      SELECT *
      FROM \`${INTRADAY_TABLE}\`
      WHERE slice_type = 'SALES_HOURLY'
        AND seller_id IN UNNEST(@seller_ids)
        AND (
          ref_date = DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 1 DAY)
          OR ref_date IN (
            DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 7 DAY),
            DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 14 DAY),
            DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 21 DAY),
            DATE_SUB(CURRENT_DATE('America/Sao_Paulo'), INTERVAL 28 DAY)
          )
        )
    )
    SELECT
      'META_INTRADAY' AS slice_type,
      FORMAT_DATE('%Y-%m-%d', CURRENT_DATE('America/Sao_Paulo')) AS ref_date,
      EXTRACT(HOUR FROM CURRENT_TIMESTAMP() AT TIME ZONE 'America/Sao_Paulo') AS hour_br,
      'ALL' AS seller_id,
      FORMAT_TIMESTAMP('%d/%m às %H:%M', MAX(IF(slice_type != 'GIBA_HOURLY', batch_updated_at, NULL)), 'America/Sao_Paulo') AS dim_1,
      FORMAT_TIMESTAMP('%d/%m às %H:%M', MAX(IF(slice_type = 'GIBA_HOURLY', batch_updated_at, NULL)), 'America/Sao_Paulo') AS dim_2,
      0 AS i1, 0 AS i2, 0 AS i3,
      0.0 AS f1, 0.0 AS f2, 0.0 AS f3, 0.0 AS f4
    FROM today_rows

    UNION ALL

    SELECT
      slice_type,
      FORMAT_DATE('%Y-%m-%d', ref_date),
      hour_br,
      seller_id,
      dim_1,
      dim_2,
      COALESCE(i1, 0),
      COALESCE(i2, 0),
      COALESCE(i3, 0),
      COALESCE(f1, 0.0),
      COALESCE(f2, 0.0),
      COALESCE(f3, 0.0),
      COALESCE(f4, 0.0)
    FROM today_rows

    UNION ALL

    SELECT
      'BASELINE_HOURLY',
      FORMAT_DATE('%Y-%m-%d', ref_date),
      hour_br,
      seller_id,
      CAST(NULL AS STRING),
      CAST(NULL AS STRING),
      COALESCE(i1, 0),
      COALESCE(i2, 0),
      COALESCE(i3, 0),
      COALESCE(f1, 0.0),
      COALESCE(f2, 0.0),
      0.0,
      0.0
    FROM baseline_rows

    UNION ALL

    SELECT
      'PMT_TODAY',
      FORMAT_DATE('%Y-%m-%d', ref_date),
      0,
      seller_id,
      COALESCE(sales_channel, 'Outros'),
      CAST(NULL AS STRING),
      CAST(SUM(COALESCE(orders_count, 0)) AS INT64),
      CAST(SUM(COALESCE(sessions_count, 0)) AS INT64),
      0,
      CAST(ROUND(SUM(COALESCE(gmv_bruto, 0.0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(receita_liquida_descontos, 0.0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(total_descontos, 0.0)), 2) AS FLOAT64),
      CAST(ROUND(SUM(COALESCE(sum_actual_days_deliv, 0.0)), 2) AS FLOAT64)
    FROM \`${CONSOLIDATED_TABLE}\`
    WHERE record_type = 'TARGET_PMT'
      AND ref_date = CURRENT_DATE('America/Sao_Paulo')
      AND seller_id IN UNNEST(@seller_ids)
    GROUP BY 2, 4, 5
  `;
}