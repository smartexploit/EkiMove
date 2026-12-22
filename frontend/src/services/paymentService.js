import { apiRequest } from './authService.js'

export async function initiateRidePayment(rideId) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/initiate`, {
    method: 'POST',
  })
}

export async function submitTransferReference(rideId, transferReference) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/submit-transfer`, {
    method: 'POST',
    body: JSON.stringify({
      transfer_reference: transferReference.trim(),
    }),
  })
}

export async function getRidePayment(rideId) {
  return apiRequest(`/api/v1/payments/rides/${rideId}`)
}


export async function initiateInterswitchPayment(rideId, customerEmail) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/interswitch/initiate`, {
    method: 'POST',
    body: JSON.stringify({ customer_email: customerEmail.trim() }),
  })
}

export async function verifyInterswitchPayment(rideId) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/interswitch/verify`, {
    method: 'POST',
  })
}

export async function getMyVirtualAccount() {
  return apiRequest('/api/v1/payments/virtual-account')
}

export async function createMyVirtualAccount() {
  return apiRequest('/api/v1/payments/virtual-account', {
    method: 'POST',
    body: JSON.stringify({ consent: true }),
  })
}

export async function previewCancellation(requestId) {
  return apiRequest(`/api/v1/ride-requests/${requestId}/cancel-preview`)
}

export async function cancelRide(requestId, reason) {
  return apiRequest(`/api/v1/ride-requests/${requestId}/cancel`, {
    method: 'POST',
    body: JSON.stringify(reason ? { reason } : {}),
  })
}

/** Paystack checkout for a ride: returns { payment, authorization_url }. */
export async function startRidePaystack(rideId) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/paystack`, { method: 'POST' })
}

export async function verifyRidePaystack(rideId) {
  return apiRequest(`/api/v1/payments/rides/${rideId}/paystack/verify`, { method: 'POST' })
}
