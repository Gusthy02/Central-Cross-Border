import { useEffect, useState } from 'react'
import { Activity, Database, Server, ShieldCheck, CircleAlert, RefreshCw } from 'lucide-react'

type Health = { status: string; cache: string }
type BigQueryHealth = { connected: boolean; project_id: string; business_date: string; location: string; tables: Record<string, { table_id: string; num_rows: number | null; last_modified: string | null }> }

export default function App() {
  const [health, setHealth] = useState<Health | null>(null)
  const [bq, setBq] = useState<BigQueryHealth | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function check() {
    setLoading(true); setError('')
    try {
      const [h, b] = await Promise.all([fetch('/api/health'), fetch('/api/health/bigquery')])
      if (!h.ok) throw new Error('API indisponível')
      setHealth(await h.json())
      const data = await b.json()
      if (!b.ok) throw new Error(data.detail?.error || 'Falha ao validar BigQuery')
      setBq(data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Erro inesperado') }
    finally { setLoading(false) }
  }
  useEffect(() => { void check() }, [])
  return <main className="shell">
    <header className="topbar"><div className="brand"><div className="brand-mark">CB</div><div><strong>Central Cross Border</strong><span>Fundação da nova aplicação</span></div></div><span className="env"><span className="dot"/> DESENVOLVIMENTO LOCAL</span></header>
    <section className="hero"><p className="eyebrow">MAGALU · CROSS BORDER</p><h1>Uma nova base para<br/><em>evoluir o painel.</em></h1><p className="intro">Frontend, backend e dados agora possuem responsabilidades separadas. Esta primeira tela verifica se os serviços essenciais estão prontos.</p></section>
    <section className="status-grid">
      <article className="status-card"><div className="card-icon"><Server size={19}/></div><span className="label">API</span><strong>{health?.status === 'ok' ? 'Online' : 'Verificando'}</strong><small>FastAPI · porta 8000</small></article>
      <article className="status-card"><div className="card-icon"><Activity size={19}/></div><span className="label">CACHE</span><strong>{health?.cache === 'redis_connected' ? 'Redis conectado' : health?.cache === 'memory_fallback' ? 'Fallback em memória' : 'Verificando'}</strong><small>Redis · porta 6379</small></article>
      <article className="status-card"><div className="card-icon"><Database size={19}/></div><span className="label">BIGQUERY</span><strong>{bq?.connected ? 'Conectado' : 'Aguardando teste'}</strong><small>Projeto maga-bigdata · US</small></article>
    </section>
    <section className="panel"><div className="panel-head"><div><p className="eyebrow">DIAGNÓSTICO DE INFRAESTRUTURA</p><h2>Conexões e permissões</h2></div><button onClick={() => void check()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Testar novamente</button></div>
      {error && <div className="error"><CircleAlert size={18}/><div><b>Não foi possível concluir o teste</b><p>{error}</p><small>Confira as credenciais ADC, permissões IAM e se o Redis está iniciado.</small></div></div>}
      {bq && <div className="success"><ShieldCheck size={19}/><div><b>Consulta de conectividade executada</b><p>Data de negócio: {bq.business_date} · Região: {bq.location} · Projeto: {bq.project_id}</p></div></div>}
      <div className="table-wrap"><table><thead><tr><th>Tabela configurada</th><th>Linhas informadas</th><th>Última modificação</th></tr></thead><tbody>{['daily','intraday'].map(k => <tr key={k}><td>{bq?.tables?.[k]?.table_id ?? (k === 'daily' ? 'tb_painel_seller_diario' : 'tb_painel_seller_intraday')}</td><td>{bq?.tables?.[k]?.num_rows?.toLocaleString('pt-BR') ?? '—'}</td><td>{bq?.tables?.[k]?.last_modified ? new Date(bq.tables[k].last_modified).toLocaleString('pt-BR') : '—'}</td></tr>)}</tbody></table></div>
      <p className="note">O teste executa uma consulta SQL leve e consulta metadados das tabelas. Ele não lê os dados de negócio nem substitui a validação das permissões de leitura usadas pelas consultas do painel.</p>
    </section>
    <footer>Central Cross Border · Migração progressiva · <a href="http://127.0.0.1:8000/docs" target="_blank" rel="noreferrer">Documentação da API</a></footer>
  </main>
}
