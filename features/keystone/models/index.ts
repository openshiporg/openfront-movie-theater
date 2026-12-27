import { User } from './User'
import { Role } from './Role'
import { OAuthApp } from './OAuthApp'
import { OAuthToken } from './OAuthToken'
import { cinemaModels } from './cinema'

export const models = { User, Role, OAuthApp, OAuthToken, ...cinemaModels }
export default models
