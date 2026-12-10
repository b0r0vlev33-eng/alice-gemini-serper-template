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

export function scoreCinemaCandidate(item) {
  // Accept both the normalized names and the raw TMDB/Kinopoisk fields.
  const rating = Math.max(0, Math.min(10, Number(item?.voteAverage ?? item?.tmdbRating ?? item?.kpRating ?? 0)));
  const votes = Math.max(0, Number(item?.voteCount ?? item?.vote_count ?? 0));
  const popularity = Math.max(0, Number(item?.popularity || 0));
  const genres = new Set((item?.genreIds || []).map(Number));
  const overview = normalize([item?.title, item?.originalTitle, item?.overview].filter(Boolean).join(" "));
  // Extra relevance for investigations, serial killers, manhunts and missing-person cases.
  const investigationSignals = [
    /\b(serial killer|serial murderer|manhunt|cold case|crime scene|murder investigation|true crime)\b|серийн(?:ый|ого)\s+убийц|маньяк|охот[аы]\s+на\s+преступник/iu,
    /\b(missing person|missing girl|missing child|disappearance|kidnapp?ing|abduction)\b|пропавш(?:ий|ая|его|ей)|исчезновени|похищени/iu,
    /\b(investigation|detective|detectives|investigator|unsolved|forensic)\b|расследован|детектив|следств|нераскрыт/iu,
    /\b(murder|homicide|serial)\b|убийств|убийц|расправ/iu
  ].filter(pattern => pattern.test(overview)).length;
  const investigationFit = Math.min(4, investigationSignals * 1.1);
  // Bayesian rating dampens titles with very few votes.
  const prior = 6.8;
  const priorVotes = 250;
  const bayesian = votes > 0 ? (votes / (votes + priorVotes)) * rating + (priorVotes / (votes + priorVotes)) * prior : prior;
  const genreFit = (genres.has(53) ? 5 : 0) + (genres.has(80) ? 4 : 0) +
    (genres.has(9648) ? 3 : 0) + (genres.has(18) ? 1 : 0) + (genres.has(27) ? 1.25 : 0);
  const supernaturalPenalty = /\b(ghost|demon|supernatural|paranormal|haunted|haunting|witch|wizard|magic|curse|exorcism|possession)\b|призрак|демон|паранорм|сверхъестеств|колдун|ведьм|магическ|проклят|экзорц|одержим/iu.test(overview) ? 5 : 0;
  const sciFiPenalty = genres.has(14) ? 8 : (genres.has(878) || genres.has(10765) ? 1.25 : 0);
  const popularitySignal = Math.min(2, Math.log10(popularity + 1) * 0.7);
  // User's preferred rating band is roughly 6.5–7.5: reward the middle,
  // but keep stronger titles eligible instead of applying a hard cutoff.
  const preferredRatingBonus = Math.max(0, 3 - Math.abs(rating - 7.0) * 2);
  return Math.round((bayesian * 2 + genreFit + investigationFit + popularitySignal + preferredRatingBonus - supernaturalPenalty - sciFiPenalty) * 100) / 100;
}
