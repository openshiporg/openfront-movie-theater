import { programme, screening } from './programme'
import HoldPicker from './HoldPicker'
import styles from './cinema.module.css'

export default async function Cinema({ film, show, access }: { film?: string; show?: string; access?: string }) {
  if (show) {
    const current = await screening(show)
    if (current) return <HoldPicker key={current.id} show={current} />
    return <main className={styles.stage}><section className={styles.programme}><h1>Screening unavailable</h1><a className={styles.cta} href="/">See other times</a></section></main>
  }
  const shows = await programme().catch(() => null)
  if (!shows) return <main className={styles.stage}><section className={styles.programme}>
    <h1>Programme unavailable</h1><a className={styles.cta} href="/">Retry programme</a>
  </section></main>
  const films = shows.filter((s,i) => shows.findIndex(f => f.slug === s.slug) === i)
  const chosen = films.find(s => s.slug === film)
  const filtered = shows.filter(s => access === 'captions' ? s.captions : access === 'subtitles' ? !!s.subtitleLanguage : access === 'audio' ? s.audioDescription : true)
  const entries = chosen ? filtered.filter(s => s.slug === chosen.slug) : filtered.filter((s,i) => filtered.findIndex(f => f.slug === s.slug) === i)
  return <main className={styles.stage}>
    <section className={styles.programme}>
      <header className={styles.top}><a className={styles.pill} href="/">{chosen ? '← Films' : 'Movie Theater'}</a><span>{chosen ? 'Showtimes' : 'Programme'}</span></header>
      <h1>{chosen?.title ?? 'At the movies'}</h1>
      {chosen && <p>{chosen.synopsis}</p>}
      <nav aria-label="Presentation access" className={styles.tools}>
        {[['','All'],['captions','Captions'],['subtitles','Subtitles'],['audio','Audio description']].map(([key,label]) =>
          <a key={key} className={styles.pill} aria-current={(access ?? '') === key ? 'page' : undefined}
            href={'?access='+key+(chosen ? '&film='+chosen.slug : '')}>{label}</a>)}
      </nav>
      {!entries.length && <p>{access ? 'No matching screenings.' : 'No upcoming screenings are published.'}</p>}
      {entries.map(item => {
        const contents = <><strong>{chosen ? item.when : item.title}</strong>
          <small>{chosen ? item.cinema + ' · ' + item.auditorium : item.rating} · {item.runtime} min · {item.format} · {item.language}</small>
          {chosen && <small>{[item.captions && 'Captions', item.subtitleLanguage && 'Subtitles: '+item.subtitleLanguage, item.audioDescription && 'Audio description'].filter(Boolean).join(' · ') || 'No access features listed'}</small>}
          <span>{chosen ? item.state : 'Showtimes'} {(!chosen || item.open) && '→'}</span></>
        return chosen && !item.open ? <div className={styles.listing} key={item.id}>{contents}</div> :
          <a key={item.id} className={styles.listing} href={chosen ? '?show=' + encodeURIComponent(item.id) : '?film=' + item.slug + '&access=' + encodeURIComponent(access ?? '')}>{contents}</a>
      })}
    </section>
  </main>
}
