'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Product } from '@/data/products';

type Currency = 'USD' | 'VES';
type UserStatus = 'Active' | 'Pending' | 'Suspended';

interface Address {
  id: string;
  label?: string; // legacy UI label
  name?: string;
  value?: string;
  agency?: string;
  details?: string;
}

interface User {
  id: string;
  name: string;
  email: string;
  role_id: string;
  phone?: string | null;
  idNumber?: string | null;
  newsletter?: boolean;
  level?: string;
  sub_level?: string;
  status: UserStatus;

  // Influencer specific
  tokens?: number | null;
  affiliate_code?: string;

  // Coach specific
  coach_tier?: 1 | 2;
  is_featured?: boolean;

  addresses: Address[];
}

export interface CartItem extends Product {
  cartItemId?: string;
  quantity: number;
}

interface Order {
  id: string;
  date?: string;
  createdAt?: string;
  status: string;
  items: CartItem[];
  total: number;
  totalVes?: number;
  bcvRate?: number;
  paymentProofUrl?: string | null;
}

export interface BcvRateInfo {
  rate: number;
  date: string;
  formatted: string;
  source?: string;
}

interface AppContextType {
  currency: Currency;
  exchangeRate: number;
  bcvInfo: BcvRateInfo | null;
  fetchBcvRate: (force?: boolean) => Promise<void>;
  user: User | null;
  cart: CartItem[];
  orders: Order[];
  toggleCurrency: () => void;
  setExchangeRate: (rate: number) => void;
  formatPrice: (usdPrice: number) => string;
  login: (userData: any) => void;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  addToCart: (product: Product, quantity?: number) => void;
  updateQuantity: (idOrCartItemId: number | string, amount: number) => void;
  removeFromCart: (idOrCartItemId: number | string) => void;
  addAddress: (label: string, value: string) => void;
  removeAddress: (id: string) => void;
  clearCart: () => void;
  completeOrder: (orderData?: any) => Promise<any>;
  cartTotal: number;
  isCartOpen: boolean;
  setCartOpen: (open: boolean) => void;
  isMenuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  isChatOpen: boolean;
  setChatOpen: (open: boolean) => void;
  authLoading: boolean;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

function normalizeUser(userData: any): User {
  return {
    id: String(userData.id || ''),
    name: userData.name || 'Usuario Supply',
    email: userData.email || '',
    role_id: userData.role_id || 'User',
    phone: userData.phone || null,
    idNumber: userData.idNumber || null,
    newsletter: userData.newsletter !== undefined ? Boolean(userData.newsletter) : true,
    level: userData.level,
    sub_level: userData.sub_level,
    status: userData.status || 'Active',
    tokens: userData.tokens ?? (userData.role_id === 'Influencer' ? 0 : null),
    affiliate_code: userData.affiliate_code,
    coach_tier: userData.coach_tier,
    is_featured: Boolean(userData.is_featured),
    addresses: Array.isArray(userData.addresses) ? userData.addresses : [],
  };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [currency, setCurrency] = useState<Currency>('USD');
  const [exchangeRate, setExchangeRateInternal] = useState<number>(60);
  const [bcvInfo, setBcvInfo] = useState<BcvRateInfo | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [authLoading, setAuthLoading] = useState(true);

  const fetchBcvRate = async (force: boolean = false) => {
    try {
      const res = await fetch(`/api/bcv${force ? '?force=true' : ''}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.rate) {
          setBcvInfo(data);
          setExchangeRateInternal(data.rate);
          if (typeof window !== 'undefined') {
            localStorage.setItem('supplymax_exchange_rate', data.rate.toString());
            localStorage.setItem('supplymax_bcv_info', JSON.stringify(data));
          }
        }
      }
    } catch (err) {
      console.error('Error fetching BCV rate:', err);
    }
  };

  const fetchOrders = useCallback(async () => {
    try {
      const res = await fetch('/api/orders', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        setOrders(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error('Error fetching orders:', err);
    }
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.authenticated && data?.user) {
          setUser(normalizeUser(data.user));
          await fetchOrders();
          return;
        }
      }
      setUser(null);
      setOrders([]);
    } catch {
      setUser(null);
    }
  }, [fetchOrders]);

  // Hydrate cart/rate from localStorage, and ALWAYS hydrate auth session from server HttpOnly cookie.
  useEffect(() => {
    try {
      // Remove legacy insecure localStorage user cache if present
      localStorage.removeItem('supplymax_user');

      const savedCart = localStorage.getItem('supplymax_cart');
      if (savedCart) {
        try {
          setCart(JSON.parse(savedCart));
        } catch (e) {
          console.error('Invalid cart in storage:', e);
        }
      }

      const savedBcv = localStorage.getItem('supplymax_bcv_info');
      if (savedBcv) {
        try {
          setBcvInfo(JSON.parse(savedBcv));
        } catch {
          // ignore
        }
      }

      const savedRate = localStorage.getItem('supplymax_exchange_rate');
      if (savedRate) {
        const parsedRate = parseFloat(savedRate);
        if (!isNaN(parsedRate) && parsedRate > 0) {
          setExchangeRateInternal(parsedRate);
        }
      }
    } catch (storageErr) {
      console.error('Error accessing localStorage:', storageErr);
    }

    refreshSession().finally(() => setAuthLoading(false));
    fetchBcvRate();
  }, [refreshSession]);

  const setExchangeRate = async (rate: number) => {
    const numRate = parseFloat(String(rate));
    if (isNaN(numRate) || numRate <= 0) return;

    setExchangeRateInternal(numRate);
    if (typeof window !== 'undefined') {
      localStorage.setItem('supplymax_exchange_rate', numRate.toString());
    }

    try {
      await fetch('/api/settings', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'exchange_rate', value: numRate.toString() }),
        cache: 'no-store',
      });
    } catch (err) {
      console.error('Error saving exchange rate to database:', err);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem('supplymax_cart', JSON.stringify(cart));
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);

  const toggleCurrency = () => {
    setCurrency((prev) => (prev === 'USD' ? 'VES' : 'USD'));
  };

  const login = (userData: any) => {
    const userObj = normalizeUser(userData);
    setUser(userObj);
    // Clean any legacy localStorage auth key
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('supplymax_user');
      } catch {
        // ignore
      }
    }
    fetchOrders();
  };

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch (err) {
      console.error('Logout error:', err);
    } finally {
      setUser(null);
      setOrders([]);
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem('supplymax_user');
          localStorage.removeItem('supplymax_orders');
        } catch {
          // ignore
        }
      }
    }
  };

  const addAddress = (label: string, value: string) => {
    if (!user) return;
    const newAddress: Address = { id: Date.now().toString(), label, value };
    setUser({ ...user, addresses: [...user.addresses, newAddress] });
  };

  const removeAddress = (id: string) => {
    if (!user) return;
    setUser({ ...user, addresses: user.addresses.filter((a) => a.id !== id) });
  };

  const addToCart = (product: Product, quantityToAdd: number = 1) => {
    const qty = Math.max(1, quantityToAdd);
    const uniqueKey = (product as any).cartItemId || `${product.id}-${product.name}-${product.price}`;

    setCart((prev) => {
      const existing = prev.find(
        (item) => (item.cartItemId || `${item.id}-${item.name}-${item.price}`) === uniqueKey
      );
      if (existing) {
        return prev.map((item) => {
          const itemKey = item.cartItemId || `${item.id}-${item.name}-${item.price}`;
          return itemKey === uniqueKey ? { ...item, quantity: item.quantity + qty } : item;
        });
      }
      return [...prev, { ...product, cartItemId: uniqueKey, quantity: qty }];
    });
  };

  const updateQuantity = (idOrCartItemId: number | string, amount: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          const itemKey = item.cartItemId || `${item.id}-${item.name}-${item.price}`;
          const matches =
            typeof idOrCartItemId === 'string'
              ? item.cartItemId === idOrCartItemId || itemKey === idOrCartItemId
              : item.id === idOrCartItemId;

          if (matches) {
            const newQty = item.quantity + amount;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter((item): item is CartItem => item !== null)
    );
  };

  const removeFromCart = (idOrCartItemId: number | string) => {
    setCart((prev) =>
      prev.filter((item) => {
        const itemKey = item.cartItemId || `${item.id}-${item.name}-${item.price}`;
        if (typeof idOrCartItemId === 'string') {
          return item.cartItemId !== idOrCartItemId && itemKey !== idOrCartItemId;
        }
        return item.id !== idOrCartItemId;
      })
    );
  };

  const clearCart = () => setCart([]);

  const [settings, setSettings] = useState<any>({});

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const res = await fetch('/api/settings', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          setSettings(data);
          if (data.exchange_rate) {
            const parsed = parseFloat(data.exchange_rate);
            if (!isNaN(parsed) && parsed > 0) {
              setExchangeRateInternal(parsed);
              if (typeof window !== 'undefined') {
                localStorage.setItem('supplymax_exchange_rate', parsed.toString());
              }
            }
          }
        }
      } catch (err) {
        console.error('Settings fetch error:', err);
      }
    };
    fetchSettings();
  }, []);

  const completeOrder = async (orderData?: any) => {
    if (cart.length === 0 || !user) return;

    try {
      const orderUsdTotal = orderData?.total ?? cartTotal;
      const orderVesTotal = orderUsdTotal * exchangeRate;

      const res = await fetch('/api/orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: cart,
          total: orderUsdTotal,
          totalVes: orderVesTotal,
          bcvRate: exchangeRate,
          customerName: orderData?.customerName || user.name,
          customerIdNumber: orderData?.customerIdNumber || user.idNumber,
          customerPhone: orderData?.customerPhone || user.phone,
          customerEmail: orderData?.customerEmail || user.email,
          ...orderData,
        }),
      });

      if (res.ok) {
        const newOrder = await res.json();
        setOrders((prev) => [newOrder, ...prev]);
        clearCart();

        await refreshSession();
        return newOrder;
      }
    } catch (err) {
      console.error('Error completing order:', err);
    }
  };

  const [isCartOpen, setCartOpen] = useState(false);
  const [isMenuOpen, setMenuOpen] = useState(false);
  const [isChatOpen, setChatOpen] = useState(false);

  const cartTotal = cart.reduce((acc, item) => {
    let itemPrice = item.price;

    if (user?.role_id === 'Coach') {
      const discountPercent =
        user.sub_level === 'Oro'
          ? parseInt(settings.coach_gold_discount) || 15
          : parseInt(settings.coach_silver_discount) || 10;

      itemPrice = item.price * (1 - discountPercent / 100);
    }

    return acc + itemPrice * item.quantity;
  }, 0);

  const formatPrice = (usdPrice: any) => {
    const num = typeof usdPrice === 'number' ? usdPrice : parseFloat(String(usdPrice)) || 0;
    if (currency === 'USD') {
      return `$${num.toFixed(2)}`;
    } else {
      const rate =
        typeof exchangeRate === 'number' ? exchangeRate : parseFloat(String(exchangeRate)) || 60;
      const vesPrice = num * rate;
      return `Bs. ${vesPrice.toLocaleString('es-VE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    }
  };

  return (
    <AppContext.Provider
      value={{
        currency,
        exchangeRate,
        bcvInfo,
        fetchBcvRate,
        user,
        cart,
        orders,
        toggleCurrency,
        setExchangeRate,
        formatPrice,
        login,
        logout,
        refreshSession,
        addToCart,
        updateQuantity,
        removeFromCart,
        addAddress,
        removeAddress,
        clearCart,
        completeOrder,
        cartTotal,
        isCartOpen,
        setCartOpen,
        isMenuOpen,
        setMenuOpen,
        isChatOpen,
        setChatOpen,
        authLoading,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error('useAppContext must be used within an AppProvider');
  }
  return context;
}
