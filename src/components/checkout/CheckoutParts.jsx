import { useId, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ChevronDown } from 'lucide-react';
import ProductArt from '../ui/ProductArt';
import PaymentMethodIcon from '../ui/PaymentMethodIcon';
import './checkout.css';

const SPRING = { type: 'spring', stiffness: 520, damping: 38 };

/** Page header: back button, small kicker, title. */
export function CheckoutHead({ kicker, title, onBack, backLabel }) {
  return (
    <div className="ck-head">
      {onBack && (
        <button type="button" className="ck-back" onClick={onBack} aria-label={backLabel}>
          <ArrowRight className="w-5 h-5 rotate-180" aria-hidden="true" />
        </button>
      )}
      <div className="ck-head__text">
        {kicker && <span className="ck-kicker">{kicker}</span>}
        <h1 className="ck-title">{title}</h1>
      </div>
    </div>
  );
}

/** Pill switch with a sliding highlight. options: [{ id, label }]. */
export function Segmented({ options, value, onChange, label, wide = false }) {
  const id = useId();
  const reduce = useReducedMotion();
  return (
    <div className={`ck-seg${wide ? ' ck-seg--wide' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((opt) => {
        const on = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={on}
            className={`ck-seg__item${on ? ' is-on' : ''}`}
            onClick={() => onChange(opt.id)}
          >
            {on && (
              <motion.span
                layoutId={`seg-${id}`}
                className="ck-seg__pill"
                transition={reduce ? { duration: 0 } : SPRING}
              />
            )}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** USD / SYP switch. In Arabic the labels read دولار / ل.س. */
export function CurrencySwitch({ money, t }) {
  if (!money.canSwitch) return null;
  return (
    <Segmented
      label={t.currencySwitchLabel}
      value={money.currency}
      onChange={money.setCurrency}
      options={[
        { id: 'USD', label: t.currencyUsdShort || 'USD' },
        { id: 'SYP', label: t.currencySypUnit || 'SYP' },
      ]}
    />
  );
}

/** A number that slides when it changes (prices, totals). */
export function AnimatedValue({ value, className }) {
  const reduce = useReducedMotion();
  return (
    <span className={className} style={{ display: 'inline-grid' }}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.bdi
          key={value}
          style={{ gridArea: '1 / 1' }}
          initial={reduce ? false : { y: 10, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { y: -10, opacity: 0 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          {value}
        </motion.bdi>
      </AnimatePresence>
    </span>
  );
}

/** Slides content in when `stepKey` changes (direction follows the reading order). */
export function StepPanel({ stepKey, direction = 1, children }) {
  const reduce = useReducedMotion();
  const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const dx = (rtl ? -1 : 1) * direction * 28;
  return (
    <AnimatePresence mode="wait" initial={false} custom={dx}>
      <motion.div
        key={stepKey}
        className="ck"
        initial={reduce ? { opacity: 0 } : { opacity: 0, x: dx }}
        animate={{ opacity: 1, x: 0 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, x: -dx }}
        transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

export function StepProgress({ step, total }) {
  const reduce = useReducedMotion();
  return (
    <div className="ck-progress" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className="ck-progress__bar">
          <motion.span
            className="ck-progress__fill"
            initial={false}
            animate={{ scaleX: i < step ? 1 : 0 }}
            transition={reduce ? { duration: 0 } : { duration: 0.35, ease: 'easeOut' }}
          />
        </span>
      ))}
    </div>
  );
}

/** The product being bought: art, pack, game, region, price. */
export function ItemSummary({ image, name, gameName, region, price, comparePrice, small = false, extra }) {
  return (
    <div className={`ck-item${small ? ' ck-item--sm' : ''}`}>
      <span className="ck-item__art">
        <ProductArt src={image} name={gameName || name} variant="thumb" imgClassName="ck-item__img" />
      </span>
      <span className="ck-item__text">
        <span className="ck-item__name"><bdi>{name}</bdi></span>
        <span className="ck-item__meta">
          {gameName && <bdi>{gameName}</bdi>}
          {region && <span className="ck-chip">{region}</span>}
          {extra}
        </span>
      </span>
      {price && (
        <span className="ck-item__price">
          {comparePrice && <s>{comparePrice}</s>}
          <b><bdi>{price}</bdi></b>
        </span>
      )}
    </div>
  );
}

/** Selectable row (payment / top-up method). */
export function OptionRow({ method, title, desc, warn = false, side, selected, disabled, onSelect }) {
  const reduce = useReducedMotion();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      className={`ck-option${selected ? ' is-on' : ''}`}
      onClick={onSelect}
    >
      <span className="ck-option__icon">
        <PaymentMethodIcon method={method} className="w-6 h-6" />
      </span>
      <span className="ck-option__text">
        <span className="ck-option__title">{title}</span>
        {desc && <span className={`ck-option__desc${warn ? ' is-warn' : ''}`}><bdi>{desc}</bdi></span>}
      </span>
      {side && <span className="ck-option__side"><bdi>{side}</bdi></span>}
      <span className="ck-radio" aria-hidden="true">
        <AnimatePresence initial={false}>
          {selected && (
            <motion.span
              className="ck-radio__dot"
              initial={reduce ? false : { scale: 0 }}
              animate={{ scale: 1 }}
              exit={reduce ? { opacity: 0 } : { scale: 0 }}
              transition={SPRING}
            />
          )}
        </AnimatePresence>
      </span>
    </button>
  );
}

/** Collapsible extra (coupon, how-to). */
export function Fold({ icon: Icon, title, children, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const reduce = useReducedMotion();
  const id = useId();
  return (
    <div className={`ck-fold${open ? ' is-open' : ''}`}>
      <button type="button" className="ck-fold__head" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        {Icon && <Icon className="w-4 h-4" aria-hidden="true" />}
        <span>{title}</span>
        <ChevronDown className="ck-fold__chev w-4 h-4" aria-hidden="true" />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={id}
            initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            style={{ overflow: 'hidden' }}
          >
            <div className="ck-fold__body">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Sticky total + main action. `top` replaces the default currency/total row when given. */
export function PayBar({ money, t, amountUsd, bigText, smallText, showTotal = true, children }) {
  const big = bigText ?? (amountUsd != null ? money.big(amountUsd) : '');
  const small = smallText ?? (amountUsd != null ? money.other(amountUsd) : '');
  return (
    <div className="ck-paybar">
      {showTotal && (
        <div className="ck-paybar__top">
          {money && <CurrencySwitch money={money} t={t} />}
          <div className="ck-paybar__sum">
            <AnimatedValue value={big} className="ck-paybar__big" />
            {small && <span className="ck-paybar__small"><bdi>≈ {small}</bdi></span>}
          </div>
        </div>
      )}
      <div className="ck-paybar__actions">{children}</div>
    </div>
  );
}
