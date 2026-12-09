import { siteOpenGraph } from "@/lib/site-meta";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import type { Expedition } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { getSiteSettings } from "@/lib/site";
import { getSiteTexts } from "@/lib/site-texts";
import { buildMediaList, tripCover } from "@/lib/media";
import { MediaGallery } from "@/components/public/MediaGallery";
import { DIFFICULTY_LABELS, ACTIVITY_LABELS, formatDate, formatPrice, seasonLabel, whatsappUrl } from "@/lib/format";
import { spotsText, tripDisplay } from "@/lib/trip-display";
import { tripLocation } from "@/components/public/ExpeditionCard";
import { getBaseUrl } from "@/lib/base-url";
import { normalizeWhatsappGroupUrl } from "@/lib/whatsapp-group";
import { CoverImage } from "@/components/public/CoverImage";
import { overlayClass, overlayNeedsTextShadow } from "@/lib/overlay";
import {
  CUSTOM_TRIP_PATH,
  catalogHref,
  categoryLabel,
  isCatalogCategory,
} from "@/lib/trip-categories";

export const dynamic = "force-dynamic";

function isVisible(exp: Pick<Expedition, "publishedAt" | "status" | "unpublishAt">): boolean {
  if (!exp.publishedAt || exp.publishedAt > new Date()) return false;
  if (!["OPEN", "LIMITED", "FULL", "COMPLETED"].includes(exp.status)) return false;
  if (exp.unpublishAt && exp.unpublishAt <= new Date()) return false;
  return true;
}

/** Una sola consulta por request, compartida entre la metadata y la página. */
const getExpedition = cache((slug: string) =>
  prisma.expedition.findUnique({
    where: { slug },
    include: {
      destination: true,
      itinerary: { orderBy: { dayNumber: "asc" } },
    },
  }),
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const exp = await getExpedition(slug);
  // Un borrador no expone su título ni su descripción a quien adivine la URL.
  if (!exp || !isVisible(exp)) return { title: "Viaje no encontrado", robots: { index: false } };

  const title = exp.seoTitle ?? exp.name;
  const description = exp.seoDescription ?? exp.shortDescription ?? undefined;
  const image = exp.ogImage ?? tripCover(exp) ?? undefined;

  return {
    title,
    description,
    openGraph: {
      ...(await siteOpenGraph()),
      title,
      description,
      type: "website",
      images: image ? [{ url: image }] : undefined,
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title,
      description,
      images: image ? [image] : undefined,
    },
  };
}

export default async function ExpeditionDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const exp = await getExpedition(slug);
  if (!exp) notFound();

  const visible = isVisible(exp);
  // Consultas independientes en paralelo (la base está en otra región: cada ida y vuelta cuenta).
  const [session, settings, texts, testimonials] = await Promise.all([
    auth(),
    getSiteSettings(),
    getSiteTexts(),
    // Solo testimonios aprobados, activos y anclados a esta expedición (los ancla el admin).
    prisma.testimonial.findMany({
      where: { expeditionId: exp.id, status: "APPROVED", active: true },
      orderBy: { createdAt: "desc" },
      take: 12,
    }),
  ]);
  const isStaff = !!session?.user;
  if (!visible && !isStaff) notFound();

  // Contar vista pública (fire-and-forget, sin bloquear el render)
  if (visible && !isStaff) {
    void prisma.expedition
      .update({ where: { id: exp.id }, data: { viewsCount: { increment: 1 } } })
      .catch(() => {});
  }

  const media = buildMediaList(exp.gallery, exp.videoUrl);
  const category = isCatalogCategory(exp.category) ? exp.category : null;
  // Qué datos eligió mostrar el administrador para este viaje.
  const show = tripDisplay(exp.publicInfo);
  const location = show.location ? tripLocation(exp) : null;
  const season = show.dates ? seasonLabel(exp.startDate, exp.endDate, exp.availableMonths) : null;
  const spots = show.spots ? spotsText(exp.capacity, exp.spotsTaken) : null;
  const description = exp.fullDescription || exp.shortDescription;

  // Chat privado con la empresa (consultas) y, si existe, el grupo de WhatsApp del viaje.
  const waMessage = exp.whatsappMessage ?? `Hola, quiero información sobre el viaje ${exp.name}.`;
  const wa = whatsappUrl(settings.whatsappNumber, waMessage);
  const groupUrl = normalizeWhatsappGroupUrl(exp.whatsappGroupUrl);

  const cover = tripCover(exp);

  // Solo datos cargados: lo que no existe no se muestra.
  // Los datos clave van en la portada; el resto, en la franja de abajo.
  const heroMeta: { label: string; value: string }[] = [];
  if (show.duration && exp.durationDays) heroMeta.push({ label: "Duración", value: `${exp.durationDays} días` });
  if (season) heroMeta.push({ label: exp.startDate ? "Fechas" : "Temporada", value: season });
  if (show.difficulty && exp.difficulty) heroMeta.push({ label: "Dificultad", value: DIFFICULTY_LABELS[exp.difficulty] });
  if (show.price && exp.price != null) heroMeta.push({ label: "Precio", value: formatPrice(exp.price, exp.currency) });
  if (spots) heroMeta.push({ label: "Lugares", value: spots });

  const facts: { label: string; value: string }[] = [];
  if (show.deposit && exp.depositPrice != null) facts.push({ label: "Seña / reserva", value: formatPrice(exp.depositPrice, exp.currency) });
  if (show.deadline && exp.registrationDeadline) facts.push({ label: "Inscripción hasta", value: formatDate(exp.registrationDeadline) });
  if (exp.minAge) facts.push({ label: "Edad mínima", value: `${exp.minAge} años` });
  if (exp.distanceKm) facts.push({ label: "Distancia", value: `${exp.distanceKm} km` });
  if (exp.maxAltitude) facts.push({ label: "Altitud máx.", value: `${exp.maxAltitude} m` });
  if (exp.elevationGain) facts.push({ label: "Desnivel", value: `+${exp.elevationGain} m` });

  const base = getBaseUrl();
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "TouristTrip",
      name: exp.name,
      description: exp.shortDescription ?? exp.subtitle ?? undefined,
      image: cover ? [cover] : undefined,
      url: `${base}/expediciones/${exp.slug}`,
      provider: { "@type": "Organization", name: settings.siteName },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: texts.expsTitle, item: `${base}/expediciones` },
        ...(category
          ? [{ "@type": "ListItem", position: 2, name: categoryLabel(category), item: `${base}${catalogHref(category)}` }]
          : []),
        { "@type": "ListItem", position: category ? 3 : 2, name: exp.name },
      ],
    },
  ];

  return (
    <>
      <script
        type="application/ld+json"
        // "<" escapado: un texto con "</script>" no puede cerrar la etiqueta.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      {!visible && isStaff && (
        <div className="fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-full bg-amber-500 px-4 py-1.5 text-sm font-semibold text-white shadow-lg">
          Vista previa · esta expedición no está publicada
        </div>
      )}

      {/* HERO */}
      <section className="relative flex min-h-[80vh] items-end overflow-hidden bg-ink">
        {cover ? (
          <CoverImage
            src={cover}
            alt={exp.name}
            sizes="100vw"
            priority
            focus={cover === exp.coverImage ? exp.coverFocus : null}
          />
        ) : (
          // Sin fotos: fondo neutro de la marca, sin imágenes ajenas al viaje.
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-br from-stone-700 via-stone-800 to-ink" />
        )}
        {/* Velo elegido en el panel (por defecto, más oscuro abajo, donde va el texto). */}
        {overlayClass(exp.coverOverlay) && (
          <div className={`absolute inset-0 bg-gradient-to-t ${overlayClass(exp.coverOverlay)}`} />
        )}
        <div className={`relative mx-auto w-full max-w-6xl px-4 pb-16 pt-32 text-white sm:px-6 ${overlayNeedsTextShadow(exp.coverOverlay) ? "hero-text-shadow" : ""}`}>
          {/* Migas de navegación */}
          <nav aria-label="Ubicación" className="mb-5 text-sm text-stone-300">
            <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <li>
                <Link href="/expediciones" className="hover:text-white">{texts.expsTitle}</Link>
              </li>
              {category && (
                <>
                  <li aria-hidden="true">/</li>
                  <li>
                    <Link href={catalogHref(category)} className="hover:text-white">
                      {categoryLabel(category)}
                    </Link>
                  </li>
                </>
              )}
            </ol>
          </nav>
          <div className="flex flex-wrap gap-2">
            {(category || exp.activityType) && (
              <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-semibold text-ink">
                {category ? categoryLabel(category) : ACTIVITY_LABELS[exp.activityType!]}
              </span>
            )}
            {location && (
              <span className="rounded-full bg-black/40 px-3 py-1 text-xs font-semibold backdrop-blur">
                {location}
                {exp.destination?.country ? ` · ${exp.destination.country}` : ""}
              </span>
            )}
          </div>
          <h1 className="mt-4 max-w-3xl font-display text-4xl font-semibold leading-[1.05] sm:text-6xl">
            {exp.name}
          </h1>
          {exp.subtitle && (
            <p className="mt-4 max-w-2xl text-lg text-stone-200">{exp.subtitle}</p>
          )}
          {/* Datos clave, solo los que existen */}
          {heroMeta.length > 0 && (
            <ul className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-stone-200">
              {heroMeta.map((m) => (
                <li key={m.label}>
                  <span className="text-stone-400">{m.label}: </span>
                  <span className="font-medium text-white">{m.value}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-8 flex flex-wrap gap-3">
            {groupUrl ? (
              <a
                href={groupUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-accent px-7 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-dark"
              >
                Unirme al grupo de WhatsApp
              </a>
            ) : wa ? (
              <a
                href={wa}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full bg-accent px-7 py-3 text-sm font-semibold text-white transition-colors hover:bg-accent-dark"
              >
                Consultar por este viaje
              </a>
            ) : null}
            <a
              href="#detalle"
              className="rounded-full border border-white/40 px-7 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
            >
              Ver el detalle
            </a>
          </div>
        </div>
      </section>

      {/* QUICK FACTS */}
      {facts.length > 0 && (
        <div className="border-b border-stone-200 bg-white">
          <dl className="mx-auto grid max-w-6xl grid-cols-2 gap-y-5 px-4 py-6 sm:grid-cols-3 sm:px-6 lg:grid-cols-5">
            {facts.map((f) => (
              <div key={f.label} className="px-2 text-center">
                <dt className="text-xs uppercase tracking-wider text-stone-500">{f.label}</dt>
                <dd className="mt-1 font-display text-lg font-semibold text-ink">{f.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div id="detalle" className="mx-auto grid max-w-6xl scroll-mt-20 gap-12 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_360px]">
        {/* MAIN */}
        <div className="min-w-0 space-y-14">
          {description && (
            <section>
              <h2 className="font-display text-2xl font-semibold text-ink">{texts.expLaExpedicion}</h2>
              <p className="rich-text mt-4 text-stone-700">{description}</p>
            </section>
          )}

          {/* ITINERARIO */}
          {exp.itinerary.length > 0 && (
            <section>
              <h2 className="font-display text-2xl font-semibold text-ink">{texts.expItinerario}</h2>
              <ol className="mt-6 space-y-6 border-l border-stone-200 pl-6">
                {/* El itinerario arranca en el Día 0 (el número guardado empieza en 1, solo cambia lo que se muestra). */}
                {exp.itinerary.map((day, i) => (
                  <li key={day.id} className="relative">
                    <span className="absolute -left-[31px] top-1 flex h-4 w-4 items-center justify-center rounded-full bg-accent ring-4 ring-paper" />
                    <p className="text-xs font-semibold uppercase tracking-wider text-accent">
                      Día {i}
                    </p>
                    <h3 className="mt-1 font-medium text-ink">{day.title}</h3>
                    {day.description && (
                      <p className="mt-1 whitespace-pre-line text-sm text-stone-600">{day.description}</p>
                    )}
                    <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-stone-500">
                      {day.distanceKm ? <span>{day.distanceKm} km</span> : null}
                      {day.elevationGain ? <span>+{day.elevationGain} m</span> : null}
                      {day.altitude ? <span>{day.altitude} m</span> : null}
                      {day.accommodation ? <span>{day.accommodation}</span> : null}
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {/* GALERÍA (fotos + videos, en pantalla completa) */}
          {media.length > 0 && (
            <section>
              <h2 className="font-display text-2xl font-semibold text-ink">{texts.expGaleria}</h2>
              <p className="mt-1 text-sm text-stone-500">Tocá una foto o video para verlo en pantalla completa.</p>
              <div className="mt-6">
                <MediaGallery items={media} />
              </div>
            </section>
          )}

          {/* INCLUYE / NO INCLUYE */}
          {(exp.includes.length > 0 || exp.excludes.length > 0) && (
            <section className="grid gap-8 sm:grid-cols-2">
              {exp.includes.length > 0 && (
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">{texts.expIncluye}</h2>
                  <ul className="mt-4 space-y-2">
                    {exp.includes.map((item, i) => (
                      <li key={i} className="flex gap-2 text-sm text-stone-700">
                        <span className="text-emerald-600">✓</span> {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {exp.excludes.length > 0 && (
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">{texts.expNoIncluye}</h2>
                  <ul className="mt-4 space-y-2">
                    {exp.excludes.map((item, i) => (
                      <li key={i} className="flex gap-2 text-sm text-stone-500">
                        <span className="text-stone-400">✕</span> {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* EQUIPAMIENTO / REQUISITOS */}
          {(exp.equipment.length > 0 || exp.requirements.length > 0) && (
            <section className="grid gap-8 sm:grid-cols-2">
              {exp.equipment.length > 0 && (
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">{texts.expEquipamiento}</h2>
                  <ul className="mt-4 list-inside list-disc space-y-1 text-sm text-stone-700">
                    {exp.equipment.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
              {exp.requirements.length > 0 && (
                <div>
                  <h2 className="font-display text-xl font-semibold text-ink">{texts.expRequisitos}</h2>
                  <ul className="mt-4 list-inside list-disc space-y-1 text-sm text-stone-700">
                    {exp.requirements.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {/* TESTIMONIOS (solo lectura; el admin decide cuáles se anclan) */}
          {testimonials.length > 0 && (
            <section>
              <h2 className="font-display text-2xl font-semibold text-ink">{texts.expTestimonios}</h2>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                {testimonials.map((t) => (
                  <figure key={t.id} className="rounded-2xl border border-stone-200 bg-white p-5">
                    {t.rating ? (
                      <p className="text-accent">
                        {"★".repeat(t.rating)}
                        <span className="text-stone-300">{"★".repeat(5 - t.rating)}</span>
                      </p>
                    ) : null}
                    <blockquote className="mt-2 text-stone-700">“{t.text}”</blockquote>
                    <figcaption className="mt-3 text-sm font-medium text-ink">— {t.authorName}</figcaption>
                  </figure>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* SIDEBAR — grupo de WhatsApp del viaje (si existe) y consulta privada */}
        <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
            <h3 className="font-display text-lg font-semibold text-ink">
              {groupUrl ? "Sumate al grupo de este viaje" : "¿Querés saber más sobre este viaje?"}
            </h3>
            <p className="mt-2 text-sm text-stone-600">
              {groupUrl
                ? "Unite al grupo de WhatsApp del viaje para enterarte de las novedades y hacer tus consultas."
                : "Escribinos por WhatsApp y te contamos los detalles: fechas, lugares y cómo participar."}
            </p>
            {groupUrl || wa ? (
              <a
                href={groupUrl ?? wa!}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-5 flex items-center justify-center gap-2 rounded-full bg-emerald-600 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-700"
              >
                <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12.05 21.785h-.004a9.86 9.86 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884" />
                </svg>
                {groupUrl ? "Unirme al grupo de WhatsApp" : "Consultar por WhatsApp"}
              </a>
            ) : (
              <p className="mt-5 rounded-lg bg-stone-100 px-4 py-3 text-sm text-stone-500">
                Configurá el número de WhatsApp en el panel para habilitar este botón.
              </p>
            )}
            <p className="mt-5 border-t border-stone-100 pt-4 text-sm text-stone-500">
              ¿Buscás algo distinto?{" "}
              <Link href={CUSTOM_TRIP_PATH} className="font-semibold text-accent hover:text-accent-dark">
                Viajes a Medida
              </Link>
            </p>
          </div>
        </aside>
      </div>

      <nav
        aria-label="Más viajes"
        className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3 border-t border-stone-200 bg-paper px-4 py-10 text-sm font-semibold"
      >
        <Link href="/expediciones" className="text-accent hover:text-accent-dark">
          ← Volver a {texts.expsTitle}
        </Link>
        {category && (
          <Link href={catalogHref(category)} className="text-stone-600 hover:text-ink">
            Más {categoryLabel(category)}
          </Link>
        )}
      </nav>
    </>
  );
}
