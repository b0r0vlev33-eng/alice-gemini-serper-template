// Explainable recommendation scoring shared by the film and music selectors.
// Scores are intentionally deterministic so they can be covered by offline tests.
const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е");

export function scoreMusicDiscoveryTrack(track, preferredArtists = [], preferredGenres = []) {
  const popularity = Math.max(0, Math.min(100, Number(track?.popularity || 0)));
  const release = String(track?.album?.release_date || "");
  const year = Number(release.slice(0, 4));
  const currentYear = new Date().getUTCFullYear();
  const age = Number.isFinite(year) && year > 1900 ? Math.max(0, currentYear - year) : 20;
  const artistNames = (track?.artists || []).map(artist => normalize(artist?.name));
  const preferred = new Set(preferredArtists.map(normalize));
  const artistMatch = artistNames.some(name => preferred.has(name));
  const genre = normalize(track?._discoveryGenre || "");
  const genreMatch = preferredGenres.some(value => normalize(value) === genre);
  // Favor credible, current discoveries in the user's own metal subgenres.
  // Artist-neighbor matches remain strongest; genre-search matches can fill gaps
  // with genuinely new artists instead of allowing broad search popularity to win.
  const popularityFit = Math.max(0, 14 - Math.abs(popularity - 42) * 0.2);
  const freshness = Math.max(0, 6 - age * 0.45);
  const collaborationPenalty = artistNames.length > 2 ? 1.5 : 0;
  const genreBonus = genreMatch ? 5 : 0;
  return Math.round((popularityFit + freshness + (artistMatch ? 18 : 0) + genreBonus - collaborationPenalty) * 100) / 100;
}

export function isCinemaCandidateEligible(item, minimumRating = 5) {
  const ratings = [item?.kpRating, item?.tmdbRating, item?.voteAverage, item?.rating]
    .map(value => Number(value))
    .filter(value => Number.isFinite(value) && value >= 1 && value <= 10);
  if (!ratings.some(value => value >= minimumRating)) return false;
  const genres = new Set((item?.genreIds || item?.genre_ids || []).map(Number));
  if ([14, 16, 10751, 10762].some(id => genres.has(id))) return false;
  const description = normalize([item?.title, item?.originalTitle, item?.overview, item?.description, item?.why].filter(Boolean).join(" "));
  const supernatural = /\b(ghost|spirit|demon|supernatural|paranormal|haunted|haunting|witch|wizard|magic|magical|curse|exorcism|possession|vampire|werewolf|zombie|occult)\b|призрак|дух(?:и|ов)?|демон|паранорм|сверхъестеств|колдун|ведьм|магическ|проклят|экзорц|одержим|вампир|оборотн|зомби|оккульт/iu;
  return !supernatural.test(description);
}

export function scoreCinemaCandidate(item, preferences = []) {
  // Accept both normalized names and raw TMDB/Kinopoisk fields.
  const rawRating = Number(item?.voteAverage ?? item?.kpRating ?? item?.tmdbRating ?? 0);
  const rating = Math.max(0, Math.min(10, rawRating));
  const votes = Math.max(0, Number(item?.voteCount ?? item?.vote_count ?? 0));
  const popularity = Math.max(0, Number(item?.popularity || 0));
  const genres = new Set((item?.genreIds || item?.genre_ids || []).map(Number));
  const overview = normalize([
    item?.title, item?.originalTitle, item?.overview, item?.description, item?.why,
    ...(Array.isArray(item?.keywords) ? item.keywords : [])
  ].filter(Boolean).join(" "));

  const investigationSignals = [
    /\b(serial killer|serial murderer|manhunt|cold case|crime scene|murder investigation|true crime)\b|серийн(?:ый|ого)\s+убийц|маньяк|охот[аы]\s+на\s+преступник/iu,
    /\b(missing person|missing girl|missing child|disappearance|kidnapp?ing|abduction)\b|пропавш(?:ий|ая|его|ей)|исчезновени|похищени/iu,
    /\b(investigation|detective|detectives|investigator|unsolved|forensic|police procedural)\b|расследован|детектив|следств|нераскрыт|полицейс\w*\s+расследован/iu,
    /\b(murder|homicide|serial)\b|убийств|убийц|расправ/iu,
    /\b(psychological thriller|psychological drama|mind game)\b|психологическ(?:ий|ая|ого)\s+(?:триллер|драм|детектив)/iu,
    /\b(nordic noir|scandinavian noir|scandinavian crime)\b|скандинавск(?:ий|ая|ого)\s+(?:нуар|детектив|триллер)/iu,
    /\b(based on a true story|based on true events)\b|основан(?:о|ный|ная)\s+на\s+реальн/iu
  ].filter(pattern => pattern.test(overview)).length;
  const investigationFit = Math.min(7, investigationSignals * 1.15);

  const genreFit = (genres.has(53) ? 5 : 0) + (genres.has(80) ? 4.5 : 0) +
    (genres.has(9648) ? 3.5 : 0) + (genres.has(18) ? 0.8 : 0) +
    (genres.has(27) ? 1.5 : 0) + (genres.has(99) ? 0.5 : 0);
  const supernatural = /\b(ghost|demon|supernatural|paranormal|haunted|haunting|witch|wizard|magic|curse|exorcism|possession|vampire|werewolf|zombie)\b|призрак|демон|паранорм|сверхъестеств|колдун|ведьм|магическ|проклят|экзорц|одержим|вампир|оборотн|зомби/iu.test(overview);
  const genrePenalty = (genres.has(14) ? 8 : 0) + (genres.has(16) ? 6 : 0) +
    (genres.has(10751) ? 4 : 0) + (genres.has(10762) ? 5 : 0) +
    (genres.has(35) ? 1.1 : 0) + (genres.has(10749) ? 1 : 0);
  const sciFiPenalty = genres.has(878) || genres.has(10765) ? 0.8 : 0;

  // Bayesian confidence is useful for TMDB results. Static Kinopoisk entries
  // have no vote count, so preserve their actual rating instead of flattening
  // every title to the same prior.
  const prior = 6.8;
  const priorVotes = 250;
  const bayesian = votes > 0
    ? (votes / (votes + priorVotes)) * rating + (priorVotes / (votes + priorVotes)) * prior
    : rating > 0 ? rating : prior;
  const popularitySignal = Math.min(2, Math.log10(popularity + 1) * 0.7);
  const preferredRatingBonus = rating > 0 ? Math.max(0, 4 - Math.abs(rating - 7.0) * 2.5) : 0;
  const formatFit = item?.type === "film" || item?.kind === "movie" ? 0.7 :
    item?.type === "series" || item?.kind === "tv" ? -0.8 : 0;
  const supernaturalPenalty = supernatural ? 7 : 0;
  let preferenceFit = 0;
  for (const preference of Array.isArray(preferences) ? preferences : []) {
    const text = normalize(preference?.text || "");
    if (!text) continue;
    const sentiment = String(preference?.sentiment || "like");
    if (sentiment === "like" || sentiment === "note") {
      if (/(детектив|расследован|криминал|убийц|преступлен)/u.test(text) && investigationSignals > 0) preferenceFit += 2.5;
      if (/(мрач|dark|психолог|триллер|напряж)/u.test(text) && (genres.has(53) || investigationSignals >= 2)) preferenceFit += 1.8;
      if (/(скандинав|нордическ|nordic|scandinav)/u.test(text) && /(скандинав|nordic|scandinav)/u.test(overview)) preferenceFit += 2.5;
      if (/(фильм|кино)/u.test(text) && (item?.type === "film" || item?.kind === "movie")) preferenceFit += 1;
      if (/сериал/u.test(text) && (item?.type === "series" || item?.kind === "tv")) preferenceFit += 1;
      if (/(без мистик|без фэнтез|без фантастик|реалист)/u.test(text) && !supernatural) preferenceFit += 1;
    } else if (sentiment === "avoid" || sentiment === "dislike") {
      const target = text.replace(/^(?:не предлагать|не нравится)\s*[:—-]?\s*/u, "").trim();
      if (target.length >= 5 && overview.includes(target)) preferenceFit -= 100;
      if (/(мистик|паранорм|сверхъест|фэнтез|магическ|призрак|демон)/u.test(text) && (supernatural || genres.has(14))) preferenceFit -= 8;
      if (/сериал/u.test(text) && (item?.type === "series" || item?.kind === "tv")) preferenceFit -= 5;
      if (/(фильм|кино)/u.test(text) && (item?.type === "film" || item?.kind === "movie")) preferenceFit -= 5;
      if (/(детектив|триллер|криминал)/u.test(text) && investigationSignals > 0) preferenceFit -= 3;
    }
  }

  return Math.round((bayesian * 1.5 + genreFit + investigationFit + popularitySignal +
    preferredRatingBonus + formatFit + preferenceFit - supernaturalPenalty - genrePenalty - sciFiPenalty) * 100) / 100;
}

export function explainCinemaCandidate(item) {
  const genres = new Set((item?.genreIds || item?.genre_ids || []).map(Number));
  const text = normalize([
    item?.title, item?.originalTitle, item?.overview, item?.description, item?.why
  ].filter(Boolean).join(" "));
  const reasons = [];
  if (/serial killer|serial murderer|серийн(?:ый|ого)\s+убийц|маньяк|охот[аы]\s+на\s+преступник/iu.test(text)) reasons.push("охота на серийного убийцу");
  if (/missing person|disappearance|kidnapp?ing|пропавш|исчезновени|похищени/iu.test(text)) reasons.push("дело об исчезновении");
  if (/cold case|unsolved|нераскрыт|стар(?:ое|ого)\s+дело/iu.test(text)) reasons.push("нераскрытое дело");
  if (genres.has(80) || /crime|криминал|преступлен/iu.test(text)) reasons.push("криминальная линия");
  if (genres.has(9648) || /detective|investigation|детектив|расследован/iu.test(text)) reasons.push("детектив и расследование");
  if (genres.has(53)) reasons.push("напряжённый триллер");
  if (genres.has(27)) reasons.push("психологический хоррор");
  if (/nordic noir|scandinavian|скандинав/iu.test(text)) reasons.push("скандинавская атмосфера");
  if (genres.has(878) || genres.has(10765)) reasons.push("научно-фантастический элемент без фэнтези");
  const unique = [...new Set(reasons)].slice(0, 3);
  return unique.length
    ? "Подходит по темам: " + unique.join(", ") + "."
    : "Подобран по жанровой близости и рейтингу; мистические и фэнтезийные сюжеты понижены в выдаче.";
}
