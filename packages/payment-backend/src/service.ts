import axios from 'axios'
import type {
  Order,
  Payment,
  PaymentFilter,
  PaymentMethod,
  PaytrailCard,
  PaytrailCardFormParameters,
  PaytrailStatus,
  UpdateFromPaytrailPaymentParameters,
  UpdateFromPaytrailRefundParameters,
  VismaPayResponse,
  VismaStatus,
} from './types'
import type { ParsedQs } from 'qs'
import {
  CheckInvoiceReturnUrlFailure,
  CheckPaytrailRefundCallbackUrlFailure,
  CheckPaytrailReturnUrlFailure,
  CheckVismaReturnUrlFailure,
  CreatePaymentFromOrderFailure,
  GetPaymentForOrderFailure,
  GetPaymentMethodListFailure,
  GetPaymentsForOrderFailure,
  GetPaymentStatusFailure,
  GetPaymentUrlFailure,
  GetRefundPaymentByRefundPaymentIdFailure,
  GetRefundPaymentForOrderByRefundIdFailure,
  GetRefundPaymentForOrderFailure,
  PaymentMethodsNotFound,
  PaymentNotFound,
  PaymentsNotFound,
  PaymentValidationError,
  RefundPaymentNotFound,
} from './errors'
import { ExperienceFailure, logger, removeItem } from '@verkkokauppa/core'
import {
  CreditCardType,
  PaymentGateway,
  PaymentStatus,
  ReferenceType,
  RefundPaymentStatus,
} from './enums'
import type { RefundPayment } from './refund/types'
import { zonedTimeToUtc } from 'date-fns-tz'
import * as Sentry from '@sentry/node'

const allowedPaymentGateways = [
  PaymentGateway.PAYTRAIL.toString(),
  PaymentGateway.VISMA.toString(),
  PaymentGateway.INVOICE.toString(),
  PaymentGateway.FREE.toString(),
]

const checkBackendUrlExists = () => {
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }
}

const getBackendUrl = () => {
  const url = process.env.PAYMENT_BACKEND_URL
  if (!url) {
    throw new Error('No payment API backend URL set')
  }
  return url
}

export const createMethodPartFromGateway = (gateway: string) => {
  let paymentMethodPart = ''

  switch (gateway) {
    case 'online-paytrail':
      paymentMethodPart = 'paytrail'
      break
    case 'online':
      paymentMethodPart = 'online'
      break
    case 'offline':
      paymentMethodPart = 'invoice'
      break
    case 'free':
      paymentMethodPart = 'free'
      break
  }
  return paymentMethodPart
}

export const createPaymentFromOrder = async (parameters: {
  order: Order
  paymentMethod: string
  gateway: string
  paymentMethodLabel?: string
  language: string
  merchantId: string | null
}): Promise<Payment> => {
  const {
    order,
    paymentMethod,
    paymentMethodLabel,
    language,
    gateway,
    merchantId,
  } = parameters
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  if (!allowedPaymentGateways.includes(gateway)) {
    throw new PaymentValidationError(
      'payment-method-validation-failed',
      'paymentMethod must be one of allowed payment gateways'
    )
  }
  const paymentMethodPart = createMethodPartFromGateway(gateway)

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/${paymentMethodPart}/createFromOrder`
  const dto = {
    paymentMethod,
    paymentMethodLabel: paymentMethod.includes('creditcard')
      ? CreditCardType.VISA_MASTERCARD
      : paymentMethodLabel || paymentMethod,
    language,
    order: {
      order: {
        ...order,
        customerFirstName: order.customer?.firstName,
        customerLastName: order.customer?.lastName,
        customerEmail: order.customer?.email,
      },
      items: order.items,
    },
    merchantId,
  }
  try {
    const result = await axios.post<Payment>(url, dto)

    return result.data
  } catch (e) {
    if (e.response?.status === 403) {
      throw new PaymentValidationError(
        'payment-validation-failed',
        'order status must be confirmed'
      )
    }
    throw new CreatePaymentFromOrderFailure(e)
  }
}

export const getOnlinePaymentMethods = async (parameters: {
  namespace: string
  totalPrice: number
  currency?: string
  order: Order
  merchantId: string | null
}): Promise<PaymentMethod[]> => {
  const {
    order: { items, ...orderDto },
    ...params
  } = parameters
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/online/get-available-methods`

  try {
    // We use POST instead of GET since we need to send complex parameters,
    // although using GET would be semantically more correct.
    const result = await axios.post<PaymentMethod[]>(url, {
      ...params,
      orderDto,
    })
    return result.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentMethodsNotFound()
    }
    throw new GetPaymentMethodListFailure(e)
  }
}

export const getOfflinePaymentMethods = async (parameters: {
  namespace: string
  totalPrice: number
  currency?: string
  order: Order
}): Promise<PaymentMethod[]> => {
  const {
    order: { items, ...orderDto },
    ...params
  } = parameters
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/offline/get-available-methods`

  try {
    // We use POST instead of GET since we need to send complex parameters,
    // although using GET would be semantically more correct.
    const result = await axios.post<PaymentMethod[]>(url, {
      ...params,
      orderDto,
    })
    return result.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentMethodsNotFound()
    }
    throw new GetPaymentMethodListFailure(e)
  }
}

export const getDefaultPaymentMethods = async (): Promise<PaymentMethod[]> => {
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/payment-method`

  try {
    // We use POST instead of GET since we need to send complex parameters,
    // although using GET would be semantically more correct.
    const result = await axios.get<PaymentMethod[]>(url)
    return result.data
  } catch (e) {
    logger.log(e)
    // Default to empty array when no payment methods created.
    return []
  }
}

export const getPaymentFiltersAdmin = async (p: {
  referenceId: string
  referenceType: ReferenceType
}): Promise<PaymentFilter[]> => {
  const { referenceId, referenceType } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }
  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/get-payment-filters`
  try {
    const res = await axios.get(url, {
      params: { referenceId, referenceType },
    })
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-get-payment-filter',
      message: 'failed to get payment filters',
      source: e,
    })
  }
}

export const getMerchantPaymentFilters = (p: { merchantId: string }) => {
  const { merchantId } = p
  return getPaymentFiltersAdmin({
    referenceType: ReferenceType.MERCHANT,
    referenceId: merchantId,
  })
}

export const getOrderPaymentFilters = (p: { orderId: string }) => {
  const { orderId } = p
  return getPaymentFiltersAdmin({
    referenceType: ReferenceType.ORDER,
    referenceId: orderId,
  })
}

export const filterPaymentMethodByGateway = (
  filteredPaymentFilters: any[],
  globallyFilteredPaymentGateways: string[]
) =>
  filteredPaymentFilters.filter((method) => {
    return !globallyFilteredPaymentGateways.includes(
      method.gateway.toLowerCase()
    )
  })

export const filterPaymentMethodsByCode = (
  filteredPaymentFilters: any[],
  globallyFilteredPaymentMethods: string[]
) =>
  filteredPaymentFilters.filter((method) => {
    return !globallyFilteredPaymentMethods.includes(method.code.toLowerCase())
  })

export const isAllowedToPayWithInvoice = (order: Order) => {
  let allItemsHaveInvoicingDate = true

  for (const item of order.items) {
    // If any item does not have an invoicingDate, set the flag to false and exit the loop
    if (!item.invoicingDate) {
      allItemsHaveInvoicingDate = false
      break
    }
  }
  return allItemsHaveInvoicingDate
}
export const isFreeOrder = (order: Order): boolean => {
  // Ensure priceTotal is a number and check if it is effectively zero
  const priceTotal =
    typeof order.priceTotal === 'string'
      ? parseFloat(order.priceTotal)
      : order.priceTotal

  if (
    (priceTotal && isNaN(<number>priceTotal)) ||
    (priceTotal !== undefined && isNaN(<number>priceTotal))
  ) {
    throw new Error('Invalid priceTotal value')
  }

  // Check if priceTotal is zero
  return priceTotal !== undefined ? priceTotal === 0 : false
}

export const getPaymentMethodList = async (parameters: {
  namespace: string
  totalPrice: number
  currency?: string
  order: Order
  merchantId: string | null
}): Promise<PaymentMethod[]> => {
  const { merchantId, order } = parameters

  // Needs to work without merchantId (orderItems) in case only invoice is needed (defaultPaymentMethods)
  const [
    onlineMethods,
    defaultPaymentMethods,
    orderPaymentFilters,
    merchantPaymentFilters,
  ] = await Promise.all([
    merchantId ? getOnlinePaymentMethods(parameters) : Promise.resolve(null),
    getDefaultPaymentMethods(),
    getOrderPaymentFilters(parameters.order),
    merchantId ? getMerchantPaymentFilters({ merchantId }) : [],
  ])
  const paymentFilters = orderPaymentFilters
    .concat(merchantPaymentFilters)
    .filter((item) => {
      // Exclude empty arrays and empty objects
      if (Array.isArray(item) && item.length === 0) {
        return false
      }
      // Exclude null, undefined, empty string, and NaN
      return item !== null && item !== undefined
    })
  const basePaymentMethodArray = onlineMethods ? onlineMethods : []
  let filteredPaymentFilters = basePaymentMethodArray
    .concat(defaultPaymentMethods)
    .filter((item) => {
      // Exclude empty arrays and empty objects
      if (Array.isArray(item) && item.length === 0) {
        return false
      }
      // Exclude null, undefined, empty string, and NaN
      return item !== null && item !== undefined
    })
    .filter((method) => {
      return !paymentFilters.find((filter) => {
        const value = filter.value.toLowerCase()
        return (
          value === method.name.toLowerCase() ||
          value === method.code.toLowerCase() ||
          value === method.group.toLowerCase() ||
          value === method.gateway.toLocaleLowerCase()
        )
      })
    })
    .filter((method) => {
      return (
        order.type !== 'subscription' ||
        (!order?.invoicingDate &&
          method.group.toLowerCase().startsWith('creditcard')) ||
        (order?.invoicingDate &&
          method.group.toLowerCase().startsWith('invoice'))
      )
    })

  const methods = process.env.FILTERED_PAYMENT_METHODS || 'nordeab2b'
  const globallyFilteredPaymentMethods = methods.split(',')
  // TODO remove Paytrail filter when we are disabling payments via visma pay
  const gateways =
    process.env.FILTERED_PAYMENT_GATEWAYS ||
    `${PaymentGateway.VISMA},${PaymentGateway.INVOICE},${PaymentGateway.FREE}`

  let globallyFilteredPaymentGateways = gateways.split(',')

  const vismaActivatedProductIds =
    process.env.PAYTRAIL_ACTIVATED_PRODUCT_IDS ||
    'b86337e8-68a0-3599-a18cdb-754ffae53f5a'

  const globallyActivatedProductIds = vismaActivatedProductIds.split(',')

  order.items.map((item) => {
    if (globallyActivatedProductIds.includes(item.productId)) {
      globallyFilteredPaymentGateways = removeItem(
        globallyFilteredPaymentGateways,
        PaymentGateway.VISMA
      )
    }
  })

  let allItemsHaveInvoicingDate = isAllowedToPayWithInvoice(order)
  // If all items have invoicingDate, remove PaymentGateway.INVOICE
  if (allItemsHaveInvoicingDate) {
    globallyFilteredPaymentGateways = removeItem(
      globallyFilteredPaymentGateways,
      PaymentGateway.INVOICE
    )
  }

  // If order priceTotal is 0 then we allow only the free payment method (remove others from payment method list)
  if (isFreeOrder(order)) {
    filteredPaymentFilters = filteredPaymentFilters.filter((paymentFilters) => {
      return (
        paymentFilters?.gateway?.toLowerCase() ===
        PaymentGateway.FREE.toString().toLowerCase()
      )
    })

    globallyFilteredPaymentGateways = removeItem(
      globallyFilteredPaymentGateways,
      PaymentGateway.FREE
    )
  }

  filteredPaymentFilters = filterPaymentMethodByGateway(
    filteredPaymentFilters,
    globallyFilteredPaymentGateways
  )

  filteredPaymentFilters = filterPaymentMethodsByCode(
    filteredPaymentFilters,
    globallyFilteredPaymentMethods
  )

  return filteredPaymentFilters
}

export const checkVismaReturnUrl = async (p: {
  params: ParsedQs
}): Promise<VismaStatus> => {
  const { params } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/online/check-return-url`

  try {
    const result = await axios.get<VismaStatus>(url, {
      params,
    })
    return result.data
  } catch (e) {
    throw new CheckVismaReturnUrlFailure(e)
  }
}

export const checkPaytrailReturnUrl = async (p: {
  params: ParsedQs
  merchantId: string
}): Promise<PaytrailStatus> => {
  const { params, merchantId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/paytrail/check-return-url`

  try {
    const result = await axios.get<PaytrailStatus>(url, {
      params: {
        ...params,
        merchantId,
      },
    })
    return result.data
  } catch (e) {
    throw new CheckPaytrailReturnUrlFailure(e)
  }
}

export const checkFreeReturnUrl = async (p: {
  orderId: string
  merchantId: string
}): Promise<PaytrailStatus> => {
  const { orderId, merchantId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/free/check-return-url`

  try {
    const result = await axios.get<PaytrailStatus>(url, {
      params: {
        orderId,
        merchantId,
      },
    })
    return result.data
  } catch (e) {
    throw new CheckPaytrailReturnUrlFailure(e)
  }
}

export const checkInvoiceReturnUrl = async (p: {
  orderId: string
  merchantId: string
}): Promise<PaytrailStatus> => {
  const { orderId, merchantId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/invoice/check-return-url`

  try {
    const result = await axios.get<PaytrailStatus>(url, {
      params: {
        orderId,
        merchantId,
      },
    })
    return result.data
  } catch (e) {
    throw new CheckInvoiceReturnUrlFailure(e)
  }
}

export const checkPaytrailCardReturnUrl = async (p: {
  params: ParsedQs
  order: Order
  merchantId: string
}): Promise<Payment> => {
  const { params, order, merchantId } = p
  const url = `${getBackendUrl()}/payment/paytrail/check-card-return-url`
  const dto = {
    order: {
      order: {
        ...order,
        customerFirstName: order.customer?.firstName,
        customerLastName: order.customer?.lastName,
        customerEmail: order.customer?.email,
      },
      items: order.items,
    },
    paymentMethod: order?.paymentMethod?.code,
    paymentMethodLabel:
      order?.paymentMethod?.name || CreditCardType.VISA_MASTERCARD,
    merchantId: merchantId,
  }

  try {
    const res = await axios.post(url, dto, {
      params: {
        ...params,
        orderId: order.orderId,
      },
    })
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-check-paytrail-card-return-url',
      message: 'Failed to check paytrail card return url',
      source: e,
    })
  }
}

export const checkPaytrailCardUpdateReturnUrl = async (p: {
  params: ParsedQs
  order: Order
}) => {
  const { params, order } = p
  const dto = {
    order: {
      order: {
        ...order,
        customerFirstName: order.customer?.firstName,
        customerLastName: order.customer?.lastName,
        customerEmail: order.customer?.email,
      },
      items: order.items,
    },
  }
  const url = `${getBackendUrl()}/payment/paytrail/check-card-update-return-url`
  try {
    const res = await axios.post<PaytrailCard>(url, dto, { params })
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-check-paytrail-card-update-return-url',
      message: 'Failed to check paytrail card update return url',
      source: e,
    })
  }
}

export const checkPaytrailRefundCallbackUrl = async (p: {
  params: ParsedQs
  merchantId: string
}): Promise<PaytrailStatus> => {
  const { params, merchantId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/refund/paytrail/check-refund-callback-url`

  try {
    const result = await axios.get<PaytrailStatus>(url, {
      params: {
        ...params,
        merchantId,
      },
    })
    return result.data
  } catch (e) {
    throw new CheckPaytrailRefundCallbackUrlFailure(e)
  }
}

export const checkFreeRefundCallbackUrl = async (p: {
  params: ParsedQs
  merchantId: string
}): Promise<PaytrailStatus> => {
  const { params, merchantId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/refund/free/check-refund-callback-url`

  try {
    const result = await axios.get<PaytrailStatus>(url, {
      params: {
        ...params,
        merchantId,
      },
    })
    return result.data
  } catch (e) {
    throw new CheckPaytrailRefundCallbackUrlFailure(e)
  }
}

export const getPaymentUrl = async (p: {
  namespace: string
  orderId: string
  user: string
  gateway: string
}): Promise<string> => {
  const { namespace, orderId, user: userId, gateway } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  let paymentMethodPart = createMethodPartFromGateway(gateway)
  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/${paymentMethodPart}/url`
  try {
    const result = await axios.get<string>(url, {
      params: { namespace, orderId, userId },
    })
    return result.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentNotFound()
    }
    throw new GetPaymentUrlFailure(e)
  }
}

export const getPaymentStatus = async (p: {
  namespace: string
  orderId: string
  user: string
}): Promise<string> => {
  const { namespace, orderId, user: userId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/online/status`

  try {
    const result = await axios.get<string>(url, {
      params: { namespace, orderId, userId },
    })
    return result.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentNotFound()
    }
    throw new GetPaymentStatusFailure(e)
  }
}

export const getPaymentForOrder = async (p: {
  orderId: string
  namespace: string
  user: string
}): Promise<Payment> => {
  const { orderId, namespace, user: userId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/online/get`

  try {
    const result = await axios.get<Payment>(url, {
      params: { orderId, namespace, userId },
    })
    return result.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentNotFound()
    }
    throw new GetPaymentForOrderFailure(e)
  }
}

export const getPaymentForOrderAdmin = async (p: {
  orderId: string
}): Promise<Payment> => {
  const { orderId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/online/get`
  try {
    const res = await axios.get(url, {
      params: { orderId },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentNotFound()
    }
    throw new GetPaymentForOrderFailure(e)
  }
}

export const getRefundPaymentForOrderAdmin = async (p: {
  orderId: string
}): Promise<RefundPayment> => {
  const { orderId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/refund-admin/refund-payment/get`
  try {
    const res = await axios.get(url, {
      params: { orderId },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new RefundPaymentNotFound()
    }
    throw new GetRefundPaymentForOrderFailure(e)
  }
}

export const getRefundPaymentForOrderAdminByRefundId = async (p: {
  refundId: string
}): Promise<[RefundPayment]> => {
  const { refundId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/refund-admin/refund-payment/get/refundId`
  try {
    const res = await axios.get(url, {
      params: { refundId },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new RefundPaymentNotFound()
    }
    throw new GetRefundPaymentForOrderByRefundIdFailure(e)
  }
}
export const getRefundPaymentAdminByRefundPaymentId = async (p: {
  refundPaymentId: string
}): Promise<RefundPayment> => {
  const { refundPaymentId } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/refund-admin/refund-payment/get/refundPaymentId`
  try {
    const res = await axios.get(url, {
      params: { refundPaymentId },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new RefundPaymentNotFound()
    }
    throw new GetRefundPaymentByRefundPaymentIdFailure(e)
  }
}

export const getPaymentsForOrderAdmin = async (
  p: {
    orderId: string
    namespace: string
  },
  paymentStatus: string
): Promise<Payment[]> => {
  const { orderId, namespace } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/online/list`
  try {
    const res = await axios.get<Payment[]>(url, {
      params: { orderId, namespace, paymentStatus },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentsNotFound()
    }
    throw new GetPaymentsForOrderFailure(e)
  }
}

export const cancelPaymentAdmin = async (
  paymentId: string
): Promise<VismaPayResponse> => {
  checkBackendUrlExists()

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/online/cancel`
  try {
    const res = await axios.get(url, {
      params: { paymentId },
    })
    return res.data
  } catch (e) {
    if (e.response?.status === 404) {
      throw new PaymentNotFound()
    }
    throw new GetPaymentForOrderFailure(e)
  }
}

export const paidPaymentExists = async (p: {
  orderId: string
  namespace: string
  user: string
}): Promise<boolean> => {
  try {
    const payment = await getPaymentForOrder(p)
    return (
      payment.status === 'payment_paid_online' ||
      payment.status === PaymentStatus.INVOICE
    )
  } catch (e) {
    if (e instanceof PaymentNotFound) {
      return false
    }
    throw e
  }
}

export const getPaidPaymentAdmin = async (p: {
  orderId: string
}): Promise<Payment | null> => {
  try {
    const payment = await getPaymentForOrderAdmin(p)
    if (payment.status !== PaymentStatus.PAID_ONLINE.toString()) {
      return null
    }
    return payment
  } catch (e) {
    if (e instanceof PaymentNotFound) {
      return null
    }
    throw e
  }
}

export const getPaidRefundPaymentAdmin = async (p: {
  orderId: string
}): Promise<RefundPayment | null> => {
  try {
    const refundPayment = await getRefundPaymentForOrderAdmin(p)
    if (refundPayment.status !== RefundPaymentStatus.PAID_ONLINE.toString()) {
      return null
    }
    return refundPayment
  } catch (e) {
    if (e instanceof RefundPaymentNotFound) {
      return null
    }
    throw e
  }
}

export const getPaidRefundPaymentAdminByRefundId = async (p: {
  refundId: string
}): Promise<RefundPayment | null> => {
  try {
    let paidRefundPayment = null
    const refundPayment = await getRefundPaymentForOrderAdminByRefundId(p)

    refundPayment.forEach((payment) => {
      if (payment.status === RefundPaymentStatus.PAID_ONLINE.toString()) {
        paidRefundPayment = payment
      }
    })

    return paidRefundPayment
  } catch (e) {
    if (e instanceof RefundPaymentNotFound) {
      return null
    }
    throw e
  }
}

export const createPaymentFromUnpaidOrder = async (p: {
  order: Order
  paymentMethod: string
  gateway: string
  paymentMethodLabel?: string
  language: string
  merchantId: string | null
}): Promise<Payment> => {
  if (await paidPaymentExists(p.order)) {
    throw new PaymentValidationError(
      'payment-already-paid-validation-failed',
      'payment cannot be created from an already paid order'
    )
  }
  return createPaymentFromOrder(p)
}

export const createAuthorizedPaymentAndGetCardUpdateUrl = async (
  order: Order
): Promise<String> => {
  checkBackendUrlExists()

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/online/create/card-renewal-payment`

  const dto = {
    order: {
      order: {
        ...order,
        customerFirstName: order.customer?.firstName,
        customerLastName: order.customer?.lastName,
        customerEmail: order.customer?.email,
      },
      items: order.items,
    },
  }

  try {
    const result = await axios.post<String>(url, dto)
    return result.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-create-card-renewal-payment',
      message: 'Failed to create card renewal payment',
      source: e as Error,
    })
  }
}

export const savePaymentFiltersAdmin = async (
  paymentFilter: PaymentFilter[]
): Promise<PaymentFilter[]> => {
  checkBackendUrlExists()

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/online/save-payment-filters`
  try {
    const res = await axios.post<PaymentFilter[]>(url, paymentFilter)
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-save-payment-filter',
      message: 'failed to save payment filter(s)',
      source: e as Error,
    })
  }
}

export const updateInternalPaymentFromPaytrail = async (
  updateFromPaytrailPaymentParameters: UpdateFromPaytrailPaymentParameters
): Promise<Payment> => {
  checkBackendUrlExists()

  const url = `${process.env.PAYMENT_BACKEND_URL}/payment/paytrail/update-from-paytrail-payment`
  try {
    const res = await axios.post<Payment>(
      url,
      updateFromPaytrailPaymentParameters
    )
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-update-internal-payment-from-paytrail',
      message: 'failed to update internal payment with paytrail data',
      source: e as Error,
    })
  }
}
export const updateInternalRefundFromPaytrail = async (
  updateFromPaytrailPaymentParameters: UpdateFromPaytrailRefundParameters
): Promise<RefundPayment> => {
  checkBackendUrlExists()

  const url = `${process.env.PAYMENT_BACKEND_URL}/refundpayment/paytrail/update-from-paytrail-refund`
  try {
    const res = await axios.post<RefundPayment>(
      url,
      updateFromPaytrailPaymentParameters
    )
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-update-internal-refund-from-paytrail',
      message: 'failed to update internal refund with paytrail data',
      source: e as Error,
    })
  }
}

export const getPaytrailPaymenCardFormParams = async (p: {
  namespace: string
  merchantId: string
  orderId: string
}): Promise<PaytrailCardFormParameters> => {
  checkBackendUrlExists()

  const { namespace, merchantId, orderId } = p
  const url = `${process.env.PAYMENT_BACKEND_URL}/subscription/get/card-form-parameters`
  try {
    const res = await axios.get<PaytrailCardFormParameters>(url, {
      params: { namespace, merchantId, orderId },
    })
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-get-card-form-parameters',
      message: 'failed to get card form parameters',
      source: e as Error,
    })
  }
}

export const getUpdatePaytrailCardFormParams = async (p: {
  namespace: string
  merchantId: string
  orderId: string
}): Promise<PaytrailCardFormParameters> => {
  checkBackendUrlExists()

  const { namespace, merchantId, orderId } = p
  const url = `${process.env.PAYMENT_BACKEND_URL}/subscription/get/update-card-form-parameters/`
  try {
    const res = await axios.get<PaytrailCardFormParameters>(url, {
      params: { namespace, merchantId, orderId },
    })
    return res.data
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-get-card-form-parameters',
      message: 'failed to get card form parameters',
      source: e as Error,
    })
  }
}

export const setPaymentStatus = async (p: {
  orderId: string
  status: PaymentStatus
}): Promise<void> => {
  const { orderId, status } = p
  if (!process.env.PAYMENT_BACKEND_URL) {
    throw new Error('No payment API backend URL set')
  }
  const url = `${process.env.PAYMENT_BACKEND_URL}/payment-admin/payment-status`
  try {
    await axios.put(url, undefined, {
      params: {
        orderId,
        status,
      },
    })
  } catch (e) {
    throw new ExperienceFailure({
      code: 'failed-to-set-payment-status',
      message: 'failed to set payment status',
      source: e as Error,
    })
  }
}

// check if this was paid late (KYV-1196)
export const checkIfPaidLate = async (p: {
  order: Order
  payment: Payment | null
}): Promise<boolean> => {
  const { order, payment } = p
  const finlandTimezone = 'Europe/Helsinki'

  try {
    // first create base date to compare to based on if there is last valid purchase date time
    // created at should come from payment, if for some reason not then from order
    // (GET payment can in theory return null)
    let createdAt = payment?.createdAt
      ? new Date(payment?.createdAt)
      : new Date(order.createdAt)
    let timeToCompareTo = order.lastValidPurchaseDateTime
      ? zonedTimeToUtc(
          new Date(order.lastValidPurchaseDateTime),
          finlandTimezone
        ) // lastValidPurchaseDateTime is in finnish time so convert it to UTC-0
      : createdAt
    // then add either 15 minutes of 60 minutes to it based on if it is last valid purchase datetime
    timeToCompareTo.setMinutes(
      timeToCompareTo.getMinutes() + (order.lastValidPurchaseDateTime ? 15 : 60)
    )

    logger.debug(
      `Checking if paid late. OrderId: ${
        order.orderId
      }, Time to compare to: ${timeToCompareTo}, Time now: ${new Date()}`
    )
    return timeToCompareTo < new Date()
  } catch (e) {
    Sentry.captureException(e, {
      extra: {
        orderId: p.order?.orderId,
        message: 'Failed to check if payment was paid late',
      },
    })
    logger.error('Failed to check if payment was paid late', e)
    return false // fallback value
  }
}
