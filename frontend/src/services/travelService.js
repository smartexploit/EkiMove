import { apiRequest } from './authService.js'

const send = (method) => (path, body) =>
  apiRequest(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
const post = send('POST')
const put = send('PUT')

// Students
export const getDepartures = () => apiRequest('/api/v1/travel/departures')
export const bookSeats = (body) => post('/api/v1/travel/bookings', body)
export const getMyTickets = () => apiRequest('/api/v1/travel/bookings')
export const cancelTicket = (id) => post(`/api/v1/travel/bookings/${id}/cancel`)
export const getPrivateRoutes = () => apiRequest('/api/v1/travel/private-routes')
export const checkPrivateCar = (routeId, departsAt) =>
  apiRequest(`/api/v1/travel/private-routes/${routeId}/check?departs_at=${encodeURIComponent(departsAt)}`)
export const bookPrivateCar = (body) => post('/api/v1/travel/private-bookings', body)
export const checkSharedDay = (routeId, day, seats = 1) =>
  apiRequest(`/api/v1/travel/shared-routes/${routeId}/check?date=${encodeURIComponent(day)}&seats=${seats}`)
export const bookSharedSeats = (body) => post('/api/v1/travel/shared-bookings', body)
export const getAdminPrivateRoutes = () => apiRequest('/api/v1/admin/travel/private-routes')
export const saveAdminPrivateRoute = (id, body) => (id ? put(`/api/v1/admin/travel/private-routes/${id}`, body)
  : post('/api/v1/admin/travel/private-routes', body))
export const getAdminPrivateCars = () => apiRequest('/api/v1/admin/travel/private-cars')
export const addAdminPrivateCar = (vehicleId) => post('/api/v1/admin/travel/private-cars', { vehicle_id: vehicleId })
export const setAdminPrivateCar = (id, isActive) => put(`/api/v1/admin/travel/private-cars/${id}`, { is_active: isActive })
export const getMessageDrivers = () => apiRequest('/api/v1/travel/drivers')
export const createPrivateRequest = (body) => post('/api/v1/travel/private-requests', body)
export const getMyPrivateRequests = () => apiRequest('/api/v1/travel/private-requests')
export const sendRequestMessage = (id, body) => post(`/api/v1/travel/private-requests/${id}/messages`, { body })
export const cancelPrivateRequest = (id) => post(`/api/v1/travel/private-requests/${id}/cancel`)
export const getRequestOffer = (id) => apiRequest(`/api/v1/travel/private-requests/${id}/offer`)
export const acceptRequestOffer = (id, body) => post(`/api/v1/travel/private-requests/${id}/book`, body)
export const getDriverRequests = () => apiRequest('/api/v1/driver/private-requests')
export const driverRequestMessage = (id, body) => post(`/api/v1/driver/private-requests/${id}/messages`, { body })
export const driverSendOffer = (id, body) => post(`/api/v1/driver/private-requests/${id}/offer`, body)
export const driverDeclineRequest = (id) => post(`/api/v1/driver/private-requests/${id}/decline`)
export const getAdminPrivateDrivers = () => apiRequest('/api/v1/admin/travel/private-drivers')
export const setAdminPrivateDriver = (id, listed) => put(`/api/v1/admin/travel/private-drivers/${id}`, { listed })
export const getAdminPrivateRequests = () => apiRequest('/api/v1/admin/travel/private-requests')
export const postQuote = (body) => post('/api/v1/travel/quote', body)
export const changeTicketPickup = (id, body) => put(`/api/v1/travel/bookings/${id}/pickup`, body)
export const startTicketCard = (id, email) => post(`/api/v1/travel/bookings/${id}/card`, { customer_email: email })
export const verifyTicketCard = (id) => post(`/api/v1/travel/bookings/${id}/card/verify`)

// Travel desk (staff)
export const adminDepartures = (includePast = false) =>
  apiRequest(`/api/v1/admin/travel/departures${includePast ? '?include_past=true' : ''}`)
export const createDeparture = (body) => post('/api/v1/admin/travel/departures', body)
export const getTravelOptions = () => apiRequest('/api/v1/admin/travel/options')
export const setTravelOptions = (body) => put('/api/v1/admin/travel/options', body)
export const updateDeparture = (id, body) => put(`/api/v1/admin/travel/departures/${id}`, body)
export const setDepartureStatus = (id, status) => post(`/api/v1/admin/travel/departures/${id}/status`, { status })
export const getManifest = (id) => apiRequest(`/api/v1/admin/travel/departures/${id}/manifest`)
export const recordTravelPayment = (bookingId, body) => post(`/api/v1/admin/travel/bookings/${bookingId}/payments`, body)
export const markTravelRefundPaid = (bookingId, reference) =>
  post(`/api/v1/admin/travel/bookings/${bookingId}/refund-paid`, { reference })
export const adminCheckIn = (id, code) => post(`/api/v1/admin/travel/departures/${id}/check-in`, { code })
export const messageTravellers = (id, message) => post(`/api/v1/admin/travel/departures/${id}/message`, { message })
export const getTravelReport = (query) => apiRequest(`/api/v1/admin/travel/report?${query}`)

// Bus drivers
export const getMyBusTrips = () => apiRequest('/api/v1/driver/travel')
export const driverCheckIn = (id, code) => post(`/api/v1/driver/travel/${id}/check-in`, { code })
export const driverTripStatus = (id, status) => post(`/api/v1/driver/travel/${id}/status`, { status })
export const driverOnMyWay = (bookingId) => post(`/api/v1/driver/travel/bookings/${bookingId}/on-my-way`)

// Safety: family link and live bus
export const shareBusTrip = (id) => post(`/api/v1/travel/bookings/${id}/share`)
export const stopSharingBusTrip = (id) => apiRequest(`/api/v1/travel/bookings/${id}/share`, { method: 'DELETE' })
export const getSharedBus = (token) => apiRequest(`/api/v1/travel/share/${encodeURIComponent(token)}`)

// Car by the hour
export const getHireOptions = () => apiRequest('/api/v1/hire/options')
export const quoteHire = (body) => post('/api/v1/hire/quote', body)
export const bookHire = (body) => post('/api/v1/hire/bookings', body)
export const getMyHires = () => apiRequest('/api/v1/hire/bookings')
export const addHireTime = (bookingId, hours) => post(`/api/v1/hire/bookings/${bookingId}/add-time`, { hours })
export const getHireOffers = () => apiRequest('/api/v1/driver/hire-offers')
export const acceptHireOffer = (id) => post(`/api/v1/driver/hire-offers/${id}/accept`)
export const declineHireOffer = (id) => post(`/api/v1/driver/hire-offers/${id}/decline`)
export const getAdminHire = () => apiRequest('/api/v1/admin/hire')
export const saveHireSettings = (body) => put('/api/v1/admin/hire/settings', body)
export const setHireDriver = (id, listed) => put(`/api/v1/admin/hire/drivers/${id}`, { listed })
